// The time-stamp authority of a React Native app (NexPdf.setTsaCallback in JS) for NexPdf.m, over the
// Swift SDK's NexPdf.setTsaCallback. Foundation and NexPdf only, so it is tested with `swift test`.
import Foundation
import NexPdf

/// The engine calls the registered closure on the thread of the NexPDF call that needs a
/// time-stamp (NexPdf.m's work queue, never the JS thread). It hands the request to `emit` (the
/// module sends it to JavaScript as an event) and waits until `resolve` brings the answer for that
/// id, from another thread (the module's method queue), or until the timeout passes. Answers for
/// unknown or expired ids are ignored.
@objc(NexPdfTsaBridge)
public final class NexPdfTsaBridge: NSObject {
    private final class Pending {
        let done = DispatchSemaphore(value: 0)
        var response: Data?
        var error: String?
    }

    struct Failure: Error, CustomStringConvertible {
        let description: String
    }

    @objc public static let shared = NexPdfTsaBridge()

    private let lock = NSLock()
    private var pending: [Int: Pending] = [:]
    private var nextId = 0
    private var emit: ((Int, String) -> Bool)?
    private var timeout: TimeInterval = 60

    /// Registers the bridge as NexPDF's TSA callback. `emit(id, requestBase64)` returns false when
    /// it cannot deliver the request (no JS listener).
    @objc public func enable(timeoutMs: Double, emit: @escaping (Int, String) -> Bool) {
        lock.lock()
        self.emit = emit
        timeout = timeoutMs > 0 ? timeoutMs / 1000 : 60
        lock.unlock()
        NexPdf.setTsaCallback { [weak self] request in
            guard let self else { throw Failure(description: "TSA callback cleared") }
            return try self.timestamp(request)
        }
    }

    /// Unregisters the callback; requests still waiting fail at once.
    @objc public func disable() {
        NexPdf.clearTsaCallback()
        lock.lock()
        emit = nil
        let waiting = pending
        pending.removeAll()
        lock.unlock()
        for p in waiting.values {
            p.error = "TSA callback cleared"
            p.done.signal()
        }
    }

    /// The JS answer for request `id`: the response (base64) or an error message. False when no
    /// request with that id is waiting.
    @objc @discardableResult
    public func resolve(id: Int, responseBase64: String?, error: String?) -> Bool {
        lock.lock()
        let p = pending.removeValue(forKey: id)
        lock.unlock()
        guard let p else { return false }
        if let error, !error.isEmpty {
            p.error = error
        } else if let b64 = responseBase64, let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters), !data.isEmpty {
            p.response = data
        } else {
            p.error = responseBase64?.isEmpty == false ? "the TSA response is not valid base64" : "the TSA callback returned no bytes"
        }
        p.done.signal()
        return true
    }

    /// Requests waiting for an answer (for tests).
    public var pendingCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return pending.count
    }

    func timestamp(_ request: Data) throws -> Data {
        lock.lock()
        guard let emit else {
            lock.unlock()
            throw Failure(description: "TSA callback cleared")
        }
        nextId += 1
        let id = nextId
        let p = Pending()
        pending[id] = p
        let wait = timeout
        lock.unlock()
        defer {
            lock.lock()
            pending.removeValue(forKey: id)
            lock.unlock()
        }
        guard emit(id, request.base64EncodedString()) else {
            throw Failure(description: "no JavaScript listener for the TSA request")
        }
        if p.done.wait(timeout: .now() + wait) == .timedOut {
            throw Failure(description: "the TSA callback did not answer within \(Int(wait * 1000)) ms")
        }
        if let response = p.response { return response }
        throw Failure(description: p.error ?? "TSA callback failed")
    }
}
