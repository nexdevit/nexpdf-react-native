import XCTest
import NexPdf
@testable import NexPdfRNBridge

/// The iOS module's NexPdfTsaBridge with the real engine and the test TSA `mock_pki_server`: the
/// engine call runs on a serial work queue (as in NexPdf.m) and blocks there, while a separate
/// "JS" queue gets the request, POSTs it and answers through `resolve`. Run by
/// `scripts/tsa-callback-e2e.sh react-native` (NEXPDF_LICENSE and NEXPDF_MOCK_PKI set).
struct Fail: Error { let text: String }

final class NexPdfTsaBridgeTests: XCTestCase {
    static func blankPdf() -> Data {
        let objs = [
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>",
        ]
        var s = "%PDF-1.7\n"
        var offsets: [Int] = []
        for (i, o) in objs.enumerated() {
            offsets.append(s.utf8.count)
            s += "\(i + 1) 0 obj\n\(o)\nendobj\n"
        }
        let xref = s.utf8.count
        s += "xref\n0 \(objs.count + 1)\n0000000000 65535 f \n"
        for off in offsets { s += String(format: "%010d 00000 n \n", off) }
        s += "trailer\n<< /Size \(objs.count + 1) /Root 1 0 R >>\nstartxref\n\(xref)\n%%EOF\n"
        return Data(s.utf8)
    }

    static func post(_ request: Data, to url: URL) throws -> Data {
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/timestamp-query", forHTTPHeaderField: "Content-Type")
        req.httpBody = request
        let done = DispatchSemaphore(value: 0)
        var result: Result<Data, Error> = .failure(Fail(text: "no answer"))
        URLSession.shared.dataTask(with: req) { data, response, error in
            if let error {
                result = .failure(error)
            } else if let http = response as? HTTPURLResponse, http.statusCode == 200, let data {
                result = .success(data)
            } else {
                result = .failure(Fail(text: "TSA HTTP"))
            }
            done.signal()
        }.resume()
        done.wait()
        return try result.get()
    }

    /// Runs `body` on the work queue and waits for it.
    static func onWork<T>(_ work: DispatchQueue, _ body: @escaping () throws -> T) -> Result<T, Error> {
        var r: Result<T, Error>!
        let done = DispatchSemaphore(value: 0)
        work.async {
            r = Result { try body() }
            done.signal()
        }
        done.wait()
        return r
    }

    func testBridgeSignsAndTimeStamps() throws {
        let env = ProcessInfo.processInfo.environment
        guard let license = env["NEXPDF_LICENSE"], let mock = env["NEXPDF_MOCK_PKI"] else {
            throw XCTSkip("set NEXPDF_LICENSE and NEXPDF_MOCK_PKI (scripts/tsa-callback-e2e.sh react-native)")
        }
        try NexPdf.activateLicense(try String(contentsOfFile: license, encoding: .utf8), appId: "nexpdf-webviewer", platform: "server")
        let server = Process()
        server.executableURL = URL(fileURLWithPath: mock)
        let stdin = Pipe(), stdout = Pipe()
        server.standardInput = stdin
        server.standardOutput = stdout
        try server.run()
        defer {
            try? stdin.fileHandleForWriting.close()
            server.waitUntilExit()
        }
        var line = Data()
        while !line.contains(UInt8(ascii: "\n")) {
            let chunk = stdout.fileHandleForReading.availableData
            if chunk.isEmpty { break }
            line.append(chunk)
        }
        let info = try JSONSerialization.jsonObject(with: line) as? [String: Any]
        let tsaUrl = try XCTUnwrap((info?["tsa_url"] as? String).flatMap(URL.init(string:)))

        let bridge = NexPdfTsaBridge.shared
        defer { bridge.disable() }
        let work = DispatchQueue(label: "work")
        let js = DispatchQueue(label: "js")
        let bt = #"{"name":"Ana","level":"B-T"}"#
        let doc = try NexPdfDocument.open(data: Self.blankPdf())

        // 1. The JS queue answers with the TSA's response.
        var requests = 0
        bridge.enable(timeoutMs: 10_000) { id, b64 in
            requests += 1
            js.async {
                do {
                    let answer = try Self.post(Data(base64Encoded: b64)!, to: tsaUrl)
                    bridge.resolve(id: id, responseBase64: answer.base64EncodedString(), error: nil)
                } catch {
                    bridge.resolve(id: id, responseBase64: nil, error: "\(error)")
                }
            }
            return true
        }
        let signed = try Self.onWork(work) { try doc.signPkcs12(p12: Data(), optionsJson: bt) }.get()
        XCTAssertEqual(requests, 1)
        let v = try NexPdf.verifySignaturesJson(data: signed)
        XCTAssertTrue(v.contains(#""timestamp":true"#) && v.contains(#""timestamp_ok":true"#), v)
        let stamped = try Self.onWork(work) { try NexPdf.addDocumentTimestampBytes(data: signed) }.get()
        XCTAssertTrue(try NexPdf.verifySignaturesJson(data: stamped).contains(#""document_timestamp":true"#))
        XCTAssertEqual(bridge.pendingCount, 0)

        // 2. A JS error fails the call.
        bridge.enable(timeoutMs: 10_000) { id, _ in
            js.async { bridge.resolve(id: id, responseBase64: nil, error: "TSA down") }
            return true
        }
        XCTAssertThrowsError(try Self.onWork(work) { try NexPdf.addDocumentTimestampBytes(data: signed) }.get()) { e in
            XCTAssertTrue("\(e)".contains("TSA callback failed"), "\(e)")
        }

        // 3. No answer: fails after the timeout; a late answer is ignored.
        var lastId = 0
        bridge.enable(timeoutMs: 300) { id, _ in
            lastId = id
            return true
        }
        let t0 = Date()
        XCTAssertThrowsError(try Self.onWork(work) { try NexPdf.addDocumentTimestampBytes(data: signed) }.get())
        XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(t0), 0.25)
        XCTAssertEqual(bridge.pendingCount, 0)
        XCTAssertFalse(bridge.resolve(id: lastId, responseBase64: "AQ==", error: nil))

        // 4. No JS listener: fails at once.
        bridge.enable(timeoutMs: 10_000) { _, _ in false }
        XCTAssertThrowsError(try Self.onWork(work) { try NexPdf.addDocumentTimestampBytes(data: signed) }.get())

        // 5. Cleared: B-T needs tsa_url again.
        bridge.disable()
        XCTAssertThrowsError(try Self.onWork(work) { try doc.signPkcs12(p12: Data(), optionsJson: bt) }.get()) { e in
            XCTAssertTrue("\(e)".contains("tsa_url"), "\(e)")
        }
    }
}
