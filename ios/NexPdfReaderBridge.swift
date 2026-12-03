// Presents the NexPdfUI reader for the React Native module (NexPdf.m).
import UIKit
import NexPdfUI

@objc(NexPdfReaderBridge)
public final class NexPdfReaderBridge: NSObject {
    private static weak var presented: NexPdfReaderViewController?

    /// Main thread only. Returns an error message, or nil once the reader is presented.
    @objc public static func present(from host: UIViewController, documentBase64: String?, fileName: String,
                                     configJSON: String, onEvent: @escaping (String, String) -> Void) -> String? {
        present(from: host, documentBase64: documentBase64, fileName: fileName, configJSON: configJSON, onEvent: onEvent, onFinish: nil)
    }

    /// As above; `onFinish` (main thread) is called once when the reader is dismissed, with
    /// `modified` (Bool), `fileName` and, when the document was changed, `path` (the saved PDF in
    /// the caches directory; the JS side reads and deletes it). Nothing is saved without it.
    @objc public static func present(from host: UIViewController, documentBase64: String?, fileName: String,
                                     configJSON: String, onEvent: @escaping (String, String) -> Void,
                                     onFinish: (([String: Any]) -> Void)?) -> String? {
        var data: Data?
        if let b64 = documentBase64, !b64.isEmpty {
            guard let d = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else { return "document is not valid base64" }
            data = d
        }
        return present(from: host, document: data, fileName: fileName, configJSON: configJSON, onEvent: onEvent, onFinish: onFinish)
    }

    /// As above, with the document read here from a file (a path or a `file://` URL), so it does
    /// not cross the bridge as base64.
    @objc public static func present(from host: UIViewController, documentPath: String, fileName: String,
                                     configJSON: String, onEvent: @escaping (String, String) -> Void,
                                     onFinish: (([String: Any]) -> Void)?) -> String? {
        let url: URL
        if documentPath.lowercased().hasPrefix("file:") {
            guard let u = URL(string: documentPath), u.isFileURL else { return "not a file URL: \(documentPath)" }
            url = u
        } else if documentPath.hasPrefix("/") {
            url = URL(fileURLWithPath: documentPath)
        } else {
            return "not a file path or a file:// URL: \(documentPath)"
        }
        let data: Data
        do { data = try Data(contentsOf: url, options: .mappedIfSafe) } catch let e { return "cannot read \(url.path): \(e.localizedDescription)" }
        return present(from: host, document: data, fileName: fileName, configJSON: configJSON, onEvent: onEvent, onFinish: onFinish)
    }

    private static func present(from host: UIViewController, document data: Data?, fileName: String,
                                configJSON: String, onEvent: @escaping (String, String) -> Void,
                                onFinish: (([String: Any]) -> Void)?) -> String? {
        let finish: ((NexPdfReaderResult?) -> Void)? = onFinish.map { done in
            { (result: NexPdfReaderResult?) in
                var map: [String: Any] = ["modified": result?.modified == true && result?.fileURL != nil, "fileName": result?.fileName ?? fileName]
                if let url = result?.fileURL {
                    if result?.modified == true { map["path"] = url.path }
                    else { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
                }
                done(map)
            }
        }
        let reader = NexPdfReaderViewController(document: data, fileName: fileName, configurationJSON: configJSON, onEvent: { event in
            let payload = JSONSerialization.isValidJSONObject(event.data)
                ? (try? JSONSerialization.data(withJSONObject: event.data)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
                : "{}"
            onEvent(event.type, payload)
        }, onFinish: finish)
        reader.modalPresentationStyle = .fullScreen
        presented = reader
        host.present(reader, animated: true)
        return nil
    }

    /// The bytes of a result file (base64), deleted after a good read. Only files in the caches
    /// directory are served. Returns nil and sets `error` on failure.
    @objc public static func readResult(path: String, error: AutoreleasingUnsafeMutablePointer<NSString?>?) -> String? {
        guard let url = cacheFile(path) else { error?.pointee = "not a NexPDF result file"; return nil }
        do {
            let data = try Data(contentsOf: url)
            removeResult(url)
            return data.base64EncodedString()
        } catch let e {
            error?.pointee = e.localizedDescription as NSString
            return nil
        }
    }

    @objc public static func discardResult(path: String) {
        if let url = cacheFile(path) { removeResult(url) }
    }

    private static func cacheFile(_ path: String) -> URL? {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        let url = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        let root = caches.resolvingSymlinksInPath().path + "/"
        return url.path.hasPrefix(root) ? url : nil
    }

    /// Each result lives in its own directory under `NexPdfReader/results`.
    private static func removeResult(_ url: URL) {
        let dir = url.deletingLastPathComponent()
        if dir.path.contains("/NexPdfReader/results/") { try? FileManager.default.removeItem(at: dir) }
        else { try? FileManager.default.removeItem(at: url) }
    }

    @objc public static func close() {
        presented?.dismiss(animated: true)
    }
}
