// Which server the app talks to (roadmap M3.6 / G.6: one App Store app for the hosted service and
// for servers of your own). In order: `-SMURL` for testing, a server pinned at build time
// (SM_SERVER_URL in the xcconfig: a copy built for one server), else the one picked on the first
// screen: Angel Mail, the hosted service, or the owner's own. The same rules as the Mac app's
// desktop/server.mjs (cleanServer, HOSTED_SERVER); keep the two in step.
import Foundation

enum ServerChoice {
    /// The hosted service, one tap on the first screen.
    static let hosted = URL(string: "https://app.angelmail.io")!
    private static let key = "sm_server"

    /// Set for testing (`-SMURL`) or at build time; then there is nothing to choose.
    static var pinned: URL? {
        if let s = UserDefaults.standard.string(forKey: "SMURL"), let u = URL(string: s) { return u }
        if let s = Bundle.main.object(forInfoDictionaryKey: "SMServerURL") as? String, s.hasPrefix("http"), let u = URL(string: s) { return u }
        return nil
    }

    static var picked: URL? { UserDefaults.standard.string(forKey: key).flatMap { URL(string: $0) } }
    static var current: URL? { pinned ?? picked }
    static var canChange: Bool { pinned == nil }

    static func save(_ u: URL) { UserDefaults.standard.set(u.absoluteString, forKey: key) }
    static func forget() { UserDefaults.standard.removeObject(forKey: key) }

    /// A typed address as an origin: https by default, http only for a server on this device or the
    /// Mac it runs beside (localhost), no name or password, path and query dropped.
    static func clean(_ input: String) -> Result<URL, ServerError> {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return .failure(ServerError("Enter your server's address.")) }
        let host0 = s.split(whereSeparator: { $0 == "/" || $0 == ":" }).first.map(String.init) ?? ""
        if s.range(of: "^[a-zA-Z][a-zA-Z0-9+.-]*://", options: .regularExpression) == nil {
            s = (isLoopback(host0) ? "http://" : "https://") + s
        }
        guard let c = URLComponents(string: s), let scheme = c.scheme?.lowercased(), let host = c.host, !host.isEmpty, !host.contains(" ") else {
            return .failure(ServerError("That doesn't look like a web address."))
        }
        if c.user != nil || c.password != nil { return .failure(ServerError("Leave the name and password out of the address.")) }
        if scheme == "http" && !isLoopback(host) { return .failure(ServerError("Use an https:// address (http only works for this device).")) }
        if scheme != "https" && scheme != "http" { return .failure(ServerError("Use an https:// address.")) }
        var o = URLComponents()
        o.scheme = scheme
        o.host = host.lowercased()
        o.port = c.port
        guard let u = o.url else { return .failure(ServerError("That doesn't look like a web address.")) }
        return .success(u)
    }

    static func isLoopback(_ host: String) -> Bool {
        let h = host.lowercased()
        return h == "localhost" || h == "127.0.0.1" || h == "[::1]" || h == "::1" || h.hasSuffix(".localhost")
    }

    /// Asks the server's /api/health: an answer in its shape (`ok` and `version`) means it is one of
    /// ours, even while it is still being set up.
    static func check(_ u: URL) async -> ServerError? {
        var r = URLRequest(url: u.appendingPathComponent("api/health"))
        r.timeoutInterval = 8
        struct Health: Decodable { var ok: Bool; var version: String? }
        do {
            let (data, _) = try await URLSession.shared.data(for: r)
            guard let h = try? JSONDecoder().decode(Health.self, from: data), h.version != nil else {
                return ServerError("\(u.host() ?? "That server") answered, but it isn't an \(Brand.name) server.")
            }
            return nil
        } catch {
            return ServerError("Couldn't reach \(u.host() ?? "that server"). Check the address and your connection.")
        }
    }
}

struct ServerError: Error, Equatable {
    var message: String
    init(_ message: String) { self.message = message }
}
