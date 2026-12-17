// What the composer opens with: a new email, a reply, a forward, a saved draft or a mailto: link.
// Replies are built the way MailApp.tsx startReply does.
import Foundation

struct ComposeDraft: Identifiable {
    enum Mode { case new, reply, replyAll, forward, draft }

    let id = UUID()
    var mode: Mode
    var to: [Person] = []
    var cc: [Person] = []
    var bcc: [Person] = []
    var subject = ""
    var html = ""
    var quoteHtml: String?
    var threadId: String?
    var inReplyTo: String?
    var references: String?
    var draftId: String?
    var attachments: [OutgoingFile] = [] // a forwarded email's files, or the saved draft's
    var review: Review? // an agent's draft from the review queue: Send goes through it
    var sendError: String? // reopened after its send failed: why
    /// Send later (UI.14): opened from Scheduled or Drafts, it was set to go then. It is off the schedule
    /// while open; closing the composer schedules it again for the same time.
    var scheduledAt: Date?

    /// The review queue item a draft belongs to (lib/queue.ts). Send, Send back and Discard decide it.
    struct Review: Hashable {
        var id: String
        var agent: String
        var kind: String
        var account: String
        var status: String
        var version: Int = 1
        var revisedAfter: String? = nil
    }

    var title: String {
        if let review { return "\(review.agent)'s draft" }
        return switch mode {
        case .new: "New Message"
        case .reply, .replyAll: "Reply"
        case .forward: "Forward"
        case .draft: "Draft"
        }
    }

    /// The mode as Draft for me names it (lib/voice.ts DraftMode).
    var voiceMode: String {
        switch mode {
        case .new: "new"
        case .reply: "reply"
        case .replyAll: "replyAll"
        case .forward: "forward"
        case .draft: "draft"
        }
    }

    init(mode: Mode) { self.mode = mode }

    init(draft d: DraftData, id draftId: String) {
        mode = .draft
        to = d.to
        cc = d.cc
        bcc = d.bcc ?? []
        subject = d.subject
        html = d.html
        attachments = d.attachments ?? []
        self.draftId = draftId
        if !d.inReplyTo.isEmpty {
            threadId = d.threadId
            inReplyTo = d.inReplyTo
            references = d.references.isEmpty ? nil : d.references
        }
    }

    static func to(_ p: Person) -> ComposeDraft {
        var d = ComposeDraft(mode: .new)
        d.to = [p]
        return d
    }

    /// A mailto: link (RFC 6068): tapped in an email, or handed over by iOS when this is the default
    /// email app (roadmap UI.12). Same rules as lib/mailto.ts `parseMailto`; keep the two in step:
    /// To from the address part and `to=`, then `cc=` and `bcc=`, "Name <address>" understood, each
    /// address once (To before Cc before Bcc), at most 50; the subject on one line, the body as text.
    /// It only fills the composer; nothing is sent from a link.
    static func mailto(_ url: URL) -> ComposeDraft {
        var d = ComposeDraft(mode: .new)
        let raw = url.absoluteString
        guard raw.count <= 64_000, let c = URLComponents(string: raw) ?? URLComponents(url: url, resolvingAgainstBaseURL: false) else { return d }
        // Percent-encoded parts, decoded once here (as lib/mailto.ts does), so "%2540" stays "%40".
        var to = mailtoPeople(c.percentEncodedPath)
        var cc: [Person] = []
        var bcc: [Person] = []
        for item in c.percentEncodedQueryItems ?? [] {
            let encoded = item.value ?? ""
            let value = encoded.removingPercentEncoding ?? encoded
            switch (item.name.removingPercentEncoding ?? item.name).lowercased() {
            case "to": to += mailtoPeople(encoded)
            case "cc": cc += mailtoPeople(encoded)
            case "bcc": bcc += mailtoPeople(encoded)
            case "subject" where d.subject.isEmpty:
                d.subject = String(value.replacingOccurrences(of: #"[\r\n]+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces).prefix(500))
            case "body" where d.html.isEmpty:
                let text = String(value.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").prefix(20_000))
                d.html = escapeHTML(text).replacingOccurrences(of: "\n", with: "<br>")
            default: break
            }
        }
        var seen = Set<String>()
        let keep = { (list: [Person]) -> [Person] in
            list.filter { p in
                guard seen.count < 50, !seen.contains(p.email.lowercased()) else { return false }
                seen.insert(p.email.lowercased())
                return true
            }
        }
        d.to = keep(to)
        d.cc = keep(cc)
        d.bcc = keep(bcc)
        return d
    }

    /// Recipients in one mailto field, still percent-encoded: split on commas (or semicolons), then decoded.
    private static func mailtoPeople(_ raw: String) -> [Person] {
        let decoded = raw.removingPercentEncoding ?? raw
        return decoded.split(whereSeparator: { $0 == "," || $0 == ";" }).compactMap { part in
            let s = String(part).trimmingCharacters(in: .whitespaces)
            var name = ""
            var email = s
            if let open = s.lastIndex(of: "<"), s.hasSuffix(">") {
                email = String(s[s.index(after: open)..<s.index(before: s.endIndex)]).trimmingCharacters(in: .whitespaces)
                name = String(s[..<open]).trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"")).trimmingCharacters(in: .whitespaces)
            }
            guard email.range(of: #"^[^\s@<>(),;:"\[\]\\]+@[^\s@<>(),;:"\[\]\\]+\.[^\s@<>(),;:"\[\]\\]+$"#, options: .regularExpression) != nil else { return nil }
            return Person(name: name, email: email)
        }
    }

    /// Reply answers the newest message from someone else (never another app's reminder note); your own
    /// addresses stay out of To and Cc.
    static func reply(_ mode: Mode, to thread: MailThread, mine: Set<String>) -> ComposeDraft {
        var d = ComposeDraft(mode: mode)
        let real = thread.messages.filter { !$0.isReminderNote }
        guard let m = real.last(where: { !$0.fromMe }) ?? real.last ?? thread.messages.last else { return d }
        let date = m.date.asDate.formatted(date: .abbreviated, time: .shortened)
        if mode == .forward {
            d.subject = thread.subject.range(of: #"^fwd?:"#, options: [.regularExpression, .caseInsensitive]) != nil ? thread.subject : "Fwd: \(thread.subject)"
            d.quoteHtml = "<br><div class=\"gmail_quote\">---------- Forwarded message ---------<br>From: \(escapeHTML(m.from.display)) &lt;\(escapeHTML(m.from.email))&gt;<br>Date: \(escapeHTML(date))<br>Subject: \(escapeHTML(m.subject))<br><br>\(m.html)</div>"
            // Forwarding takes the email's files along; each can be removed.
            d.attachments = m.attachments.map { a in
                OutgoingFile(id: "fw" + a.partId.replacingOccurrences(of: ".", with: "_"), filename: a.filename, mimeType: a.mimeType, size: a.size, inline: false, source: .gmail(a.messageId, a.partId))
            }
            return d
        }
        let notMe = { (p: Person) in !mine.contains(p.email.lowercased()) }
        let base = m.fromMe ? m.to : [m.from]
        d.to = base.count == 1 ? base : base.filter(notMe)
        if mode == .replyAll {
            d.cc = ((m.fromMe ? [] : m.to) + m.cc).filter(notMe).filter { p in !d.to.contains { $0.email.lowercased() == p.email.lowercased() } }
        }
        d.subject = thread.subject.range(of: #"^re:"#, options: [.regularExpression, .caseInsensitive]) != nil ? thread.subject : "Re: \(thread.subject)"
        d.quoteHtml = "<br><div class=\"gmail_quote\">On \(escapeHTML(date)), \(escapeHTML(m.from.display)) &lt;\(escapeHTML(m.from.email))&gt; wrote:<blockquote style=\"margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex\">\(m.html)</blockquote></div>"
        d.threadId = thread.id
        d.inReplyTo = m.messageIdHeader
        d.references = [m.references, m.messageIdHeader].filter { !$0.isEmpty }.joined(separator: " ")
        return d
    }
}

func escapeHTML(_ s: String) -> String {
    s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
}

/// `Name <email>`, `email`, or several separated by commas or semicolons (web format.ts textToPeople).
func parsePeople(_ text: String) -> [Person] {
    text.split(whereSeparator: { ",;\n".contains($0) }).compactMap { raw in
        let x = raw.trimmingCharacters(in: .whitespaces)
        if x.isEmpty { return nil }
        if let open = x.lastIndex(of: "<"), let close = x.lastIndex(of: ">"), open < close {
            let name = x[..<open].trimmingCharacters(in: CharacterSet(charactersIn: "\" ")).trimmingCharacters(in: .whitespaces)
            return Person(name: name, email: String(x[x.index(after: open)..<close]).trimmingCharacters(in: .whitespaces))
        }
        return Person(name: "", email: x)
    }
}

func validEmail(_ e: String) -> Bool {
    e.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil
}

/// Snippet variables from the first recipient (lib/mime.ts fillVariables).
func fillVariables(_ html: String, _ to: Person?) -> String {
    guard let to else { return html }
    let full = to.display
    let vars = ["first_name": to.first, "last_name": full.split(separator: " ").dropFirst().joined(separator: " "), "name": full, "email": to.email]
    var out = html
    for (k, v) in vars where !v.isEmpty { out = out.replacingOccurrences(of: "{\(k)}", with: escapeHTML(v)) }
    return out
}
