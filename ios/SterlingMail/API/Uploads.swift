// Puts a file picked in the composer where the server can read it at send time (lib/uploads.ts).
// On a Vercel deployment that is the private Vercel Blob store, uploaded straight from the
// phone so its size isn't held to a function's 4.5 MB request cap: the server signs a token for one
// path under your own prefix (POST /api/uploads, Blob's client-upload handshake), then the file is
// PUT to Blob's API, as @vercel/blob's upload() does (pinned to @vercel/blob 2.8.2, API version 13).
// Any other store (lib/storage.ts) answers with `upload`, the one request to make: a presigned PUT
// straight to an S3 bucket, or a POST to the server's own /api/uploads/local.
import Foundation

enum Uploads {
    /// Gmail's limit for all files on one email (lib/attachments.ts MAX_ATTACH_BYTES).
    static let maxBytes = 25_000_000

    static func overLimit(_ total: Int) -> String? {
        guard total > maxBytes else { return nil }
        return "Attachments can be up to 25 MB in total (Gmail's limit). These come to \(String(format: "%.1f", Double(total) / 1_000_000)) MB: remove one, or share the big file as a link."
    }

    private struct Target: Decodable { var method: String; var url: String; var headers: [String: String] }
    private struct Config: Decodable { var mode: String; var key: String; var upload: Target? }
    private struct Token: Decodable { var clientToken: String }
    private struct Put: Decodable { var pathname: String }
    private struct Stored: Decodable { var key: String? }

    static func upload(_ data: Data, filename: String, mimeType: String, account: String, progress: @escaping @Sendable (Double) -> Void) async throws -> FileSource {
        let api = APIClient.shared
        let name = filename.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&=+"))) ?? "file"
        let type = mimeType.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "/.-"))) ?? ""
        let cfg: Config = try await api.get("/api/uploads?name=\(name)&size=\(data.count)&type=\(type)", account: account)
        switch cfg.mode {
        case "blob":
            struct Ask: Encodable {
                struct Payload: Encodable { var pathname: String; var multipart = false; var clientPayload: String? = nil }
                var type = "blob.generate-client-token"
                var payload: Payload
            }
            let t: Token = try await api.post("/api/uploads", Ask(payload: .init(pathname: cfg.key)), account: account, busy: false)
            var q = URLComponents(string: "https://vercel.com/api/blob/")!
            q.queryItems = [URLQueryItem(name: "pathname", value: cfg.key)]
            var r = URLRequest(url: q.url!)
            r.httpMethod = "PUT"
            r.timeoutInterval = 300
            // vercel_blob_client_<storeId>_<…>
            let storeId = t.clientToken.split(separator: "_").dropFirst(3).first.map(String.init) ?? ""
            for (k, v) in [
                "authorization": "Bearer \(t.clientToken)",
                "x-api-version": "13",
                "x-vercel-blob-store-id": storeId,
                "x-vercel-blob-access": "private",
                "x-content-type": mimeType,
                "x-content-length": String(data.count),
                "x-api-blob-request-id": "\(storeId):\(Int(Date().timeIntervalSince1970 * 1000)):\(UUID().uuidString.prefix(8))",
                "x-api-blob-request-attempt": "0",
            ] { r.setValue(v, forHTTPHeaderField: k) }
            let put: Put = try await send(r, data, progress: progress, what: filename)
            return .upload(put.pathname)
        default:
            // A server from before the storage port answers "local" without a target.
            let local = cfg.mode == "local" ? Target(method: "POST", url: "/api/uploads/local", headers: [
                "x-filename": filename.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file",
                "content-type": mimeType,
            ]) : nil
            guard let target = cfg.upload ?? local else { break }
            // Our own server: a path, with the inbox. A store's presigned URL: as given, nothing added.
            let own = target.url.hasPrefix("/")
            guard let url = own ? api.url(target.url) : URL(string: target.url) else { break }
            var r = URLRequest(url: url)
            r.httpMethod = target.method
            r.timeoutInterval = 300
            for (k, v) in target.headers { r.setValue(v, forHTTPHeaderField: k) }
            if own && !account.isEmpty { r.setValue(account, forHTTPHeaderField: "x-sm-account") }
            let stored: Stored = try await send(r, data, progress: progress, what: filename, emptyOK: !own)
            return .upload(stored.key ?? cfg.key)
        }
        throw APIError(status: 503, message: "Attachments aren't set up on this server yet")
    }

    /// Files removed from the composer (or a discarded draft) don't wait for the daily clean-up.
    static func drop(_ keys: [String], account: String) {
        guard !keys.isEmpty else { return }
        struct Body: Encodable { var keys: [String] }
        Task { let _: OK? = try? await APIClient.shared.post("/api/uploads", Body(keys: keys), method: "DELETE", account: account, busy: false) }
    }

    private static func send<T: Decodable>(_ r: URLRequest, _ data: Data, progress: @escaping @Sendable (Double) -> Void, what: String, emptyOK: Bool = false) async throws -> T {
        let watcher = Progress(report: progress)
        let (body, response) = try await APIClient.shared.session.upload(for: r, from: data, delegate: watcher)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            let msg = (try? JSONDecoder().decode([String: AnyCodable].self, from: body))?["error"]?.string
            throw APIError(status: code, message: msg ?? "\(what) didn't upload (\(code))")
        }
        // A store's own reply (S3 answers a PUT with an empty body) carries nothing for us.
        let reply = emptyOK && (try? JSONDecoder().decode(T.self, from: body)) == nil ? Data("{}".utf8) : body
        guard let out = try? JSONDecoder().decode(T.self, from: reply) else { throw APIError(status: code, message: "\(what) didn't upload: unexpected reply") }
        return out
    }

    private final class Progress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        let report: @Sendable (Double) -> Void
        init(report: @escaping @Sendable (Double) -> Void) { self.report = report }
        func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData _: Int64, totalBytesSent sent: Int64, totalBytesExpectedToSend total: Int64) {
            guard total > 0 else { return }
            report(Double(sent) / Double(total))
        }
    }
}
