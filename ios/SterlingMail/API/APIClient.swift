// Talks to the Sterling Mail server the same way the web client does (components/api.ts): JSON,
// the signed-in session cookie, and `x-sm-account` naming the inbox each request is for.
import Foundation

struct APIError: LocalizedError {
    var status: Int
    var message: String
    var errorDescription: String? { message }
    var signedOut: Bool { status == 401 }
}

final class APIClient: @unchecked Sendable {
    /// The server in use (API/ServerChoice.swift): `-SMURL`, one pinned at build time, or the one
    /// picked on the first screen. Before anything is picked nothing is asked of it.
    static var origin: URL { ServerChoice.current ?? ServerChoice.hosted }

    static let shared = APIClient()

    /// The inbox every mail request is for; the server checks it belongs to the signed-in owner.
    var account = ""

    let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.httpCookieStorage = .shared
        c.httpShouldSetCookies = true
        c.httpCookieAcceptPolicy = .always
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 30
        c.httpAdditionalHeaders = ["User-Agent": "SterlingMailApp/2.0 (iPhone; native)"]
        return URLSession(configuration: c)
    }()

    func url(_ path: String) -> URL {
        URL(string: path, relativeTo: Self.origin)!.absoluteURL
    }

    private func request(_ path: String, method: String, body: Data?, account asked: String? = nil) -> URLRequest {
        var r = URLRequest(url: url(path))
        r.httpMethod = method
        r.setValue("application/json", forHTTPHeaderField: "content-type")
        let inbox = asked ?? account
        if !inbox.isEmpty { r.setValue(inbox, forHTTPHeaderField: "x-sm-account") }
        r.httpBody = body
        return r
    }

    /// `account` names another inbox than the open one (the composer's From). `busy` shows the busy
    /// envelope while it runs (Views/BusyBuddy.swift): changes show it unless told not to, reads only
    /// when the owner is waiting on them.
    func get<T: Decodable>(_ path: String, account: String? = nil, busy: Bool = false, as: T.Type = T.self) async throws -> T {
        try await send(request(path, method: "GET", body: nil, account: account), busy: busy)
    }

    /// `timeout`: seconds to wait for a slow answer (a sweep of the inbox), instead of the session's 30.
    func post<T: Decodable>(_ path: String, _ body: some Encodable, method: String = "POST", account: String? = nil, busy: Bool = true, timeout: TimeInterval? = nil, as: T.Type = T.self) async throws -> T {
        var r = request(path, method: method, body: try JSONEncoder().encode(body), account: account)
        if let timeout { r.timeoutInterval = timeout }
        return try await send(r, busy: busy)
    }

    func delete<T: Decodable>(_ path: String, account: String? = nil, busy: Bool = true, as: T.Type = T.self) async throws -> T {
        try await send(request(path, method: "DELETE", body: nil, account: account), busy: busy)
    }

    private func send<T: Decodable>(_ r: URLRequest, busy: Bool) async throws -> T {
        guard busy else { return try await send(r) }
        await Busy.shared.start()
        do {
            let v: T = try await send(r)
            await Busy.shared.finish(ok: true)
            return v
        } catch {
            await Busy.shared.finish(ok: error is CancellationError || (error as? URLError)?.code == .cancelled)
            throw error
        }
    }

    private func send<T: Decodable>(_ r: URLRequest) async throws -> T {
        let (data, response) = try await session.data(for: r)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            let msg = (try? JSONDecoder().decode([String: AnyCodable].self, from: data))?["error"]?.string
            throw APIError(status: code, message: msg ?? "Request failed (\(code))")
        }
        if T.self == Empty.self { return Empty() as! T }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError(status: code, message: "Unexpected reply from the server")
        }
    }

    /// Downloads one attachment with the session cookie into its own folder, keeping its name.
    func download(_ a: Attachment) async throws -> URL {
        var r = URLRequest(url: url(a.url))
        if !account.isEmpty { r.setValue(account, forHTTPHeaderField: "x-sm-account") }
        let (tmp, response) = try await session.download(for: r)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else { throw APIError(status: code, message: "Couldn't download \(a.filename)") }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("Attachments/\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let name = a.filename.isEmpty ? "attachment" : a.filename.replacingOccurrences(of: "/", with: "-")
        let target = dir.appendingPathComponent(name)
        try FileManager.default.moveItem(at: tmp, to: target)
        return target
    }
}

struct Empty: Codable {}
struct OK: Codable { var ok: Bool? }

/// Just enough to read `{ "error": "…" }` out of any reply.
struct AnyCodable: Decodable {
    var string: String?
    init(from decoder: Decoder) throws {
        string = try? decoder.singleValueContainer().decode(String.self)
    }
}
