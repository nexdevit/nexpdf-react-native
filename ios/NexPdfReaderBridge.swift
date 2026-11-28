// Presents the NexPdfUI reader for the React Native module (NexPdf.m).
import UIKit
import NexPdfUI

@objc(NexPdfReaderBridge)
public final class NexPdfReaderBridge: NSObject {
    private static weak var presented: NexPdfReaderViewController?

    /// Main thread only. Returns an error message, or nil once the reader is presented.
    @objc public static func present(from host: UIViewController, documentBase64: String?, fileName: String,
                                     configJSON: String, onEvent: @escaping (String, String) -> Void) -> String? {
        var data: Data?
        if let b64 = documentBase64, !b64.isEmpty {
            guard let d = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else { return "document is not valid base64" }
            data = d
        }
        let reader = NexPdfReaderViewController(document: data, fileName: fileName, configurationJSON: configJSON) { event in
            let payload = JSONSerialization.isValidJSONObject(event.data)
                ? (try? JSONSerialization.data(withJSONObject: event.data)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
                : "{}"
            onEvent(event.type, payload)
        }
        reader.modalPresentationStyle = .fullScreen
        presented = reader
        host.present(reader, animated: true)
        return nil
    }

    @objc public static func close() {
        presented?.dismiss(animated: true)
    }
}
