// The composer's body: a native UITextView (selection, loupe, dictation, autocorrect, the system
// B/I/U menu) that keeps bold, italic, underline and links, turned into email HTML on send.
import SwiftUI
import UIKit

@MainActor @Observable
final class RichTextController {
    weak var textView: UITextView?
    var plainText = ""
    var isEmpty: Bool { plainText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var onChange: () -> Void = {}

    var html: String { textView.map { htmlFrom($0.attributedText) } ?? "" }

    func focus() { textView?.becomeFirstResponder() }

    func toggle(_ trait: UIFontDescriptor.SymbolicTraits) {
        guard let tv = textView else { return }
        let range = tv.selectedRange
        if range.length == 0 {
            // No selection: switch the style for what is typed next.
            var attrs = tv.typingAttributes
            let font = (attrs[.font] as? UIFont) ?? bodyFont()
            attrs[.font] = font.toggling(trait)
            tv.typingAttributes = attrs
            return
        }
        let storage = tv.textStorage
        let allHave = { () -> Bool in
            var all = true
            storage.enumerateAttribute(.font, in: range) { v, _, _ in
                if !((v as? UIFont)?.fontDescriptor.symbolicTraits.contains(trait) ?? false) { all = false }
            }
            return all
        }()
        storage.beginEditing()
        storage.enumerateAttribute(.font, in: range) { v, r, _ in
            let f = (v as? UIFont) ?? bodyFont()
            storage.addAttribute(.font, value: allHave ? f.removing(trait) : f.adding(trait), range: r)
        }
        storage.endEditing()
        tv.selectedRange = range
        changed()
    }

    /// Puts a link on the selected words, or inserts the address itself.
    func link(_ raw: String) {
        guard let tv = textView else { return }
        let s = raw.trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty else { return }
        let href = s.range(of: #"^(https?:|mailto:|tel:)"#, options: [.regularExpression, .caseInsensitive]) != nil ? s : "https://\(s)"
        guard let url = URL(string: href) else { return }
        let range = tv.selectedRange
        if range.length > 0 {
            tv.textStorage.addAttribute(.link, value: url, range: range)
        } else {
            let a = NSMutableAttributedString(string: s, attributes: tv.typingAttributes)
            a.addAttribute(.link, value: url, range: NSRange(location: 0, length: a.length))
            tv.textStorage.insert(a, at: range.location)
            tv.selectedRange = NSRange(location: range.location + a.length, length: 0)
        }
        changed()
    }

    /// Enter or Space after a web address makes it a link (lib/autolink.ts on the web); the typed
    /// character then goes in after it, outside the link.
    func linkTyped(before location: Int) {
        guard let tv = textView, let (range, url) = Autolink.before(tv.textStorage.string as NSString, at: location),
              tv.textStorage.attribute(.link, at: range.location, effectiveRange: nil) == nil else { return }
        tv.textStorage.addAttribute(.link, value: url, range: range)
        var attrs = tv.typingAttributes
        attrs[.link] = nil
        tv.typingAttributes = attrs
    }

    /// A paste that is one web address goes in as a link.
    func pasteLink(_ text: String, in range: NSRange) -> Bool {
        guard let tv = textView, let url = Autolink.pasted(text) else { return false }
        var attrs = tv.typingAttributes
        attrs[.link] = nil
        let a = NSMutableAttributedString(string: text.trimmingCharacters(in: .whitespacesAndNewlines), attributes: attrs)
        a.addAttribute(.link, value: url, range: NSRange(location: 0, length: a.length))
        tv.textStorage.replaceCharacters(in: range, with: a)
        tv.selectedRange = NSRange(location: range.location + a.length, length: 0)
        tv.typingAttributes = attrs
        changed()
        return true
    }

    /// A snippet (HTML) at the cursor.
    func insertHTML(_ html: String) {
        guard let tv = textView else { return }
        let a = attributedFrom(html)
        let range = tv.selectedRange
        tv.textStorage.replaceCharacters(in: range, with: a)
        tv.selectedRange = NSRange(location: range.location + a.length, length: 0)
        changed()
    }

    /// Draft for me: the whole body replaced as one step, so Undo (shake) brings the notes back. Plain
    /// text, so the blank lines between paragraphs stay (the HTML importer turns <p> into spacing that
    /// the body doesn't keep).
    func replaceAll(text: String) {
        guard let tv = textView else { return }
        let before = NSAttributedString(attributedString: tv.attributedText)
        tv.undoManager?.registerUndo(withTarget: self) { c in
            MainActor.assumeIsolated { c.restore(before) }
        }
        tv.attributedText = NSAttributedString(string: text, attributes: [.font: bodyFont(), .foregroundColor: UIColor.label])
        tv.selectedRange = NSRange(location: tv.attributedText.length, length: 0)
        changed()
    }

    private func restore(_ a: NSAttributedString) {
        textView?.attributedText = a
        changed()
    }

    func load(html: String) {
        guard let tv = textView else { return }
        tv.attributedText = attributedFrom(html)
        plainText = tv.text
    }

    func changed() {
        plainText = textView?.text ?? ""
        onChange()
    }
}

struct RichTextEditor: UIViewRepresentable {
    var controller: RichTextController
    var initialHTML: String

    func makeCoordinator() -> Coordinator { Coordinator(controller) }

    func makeUIView(context: Context) -> UITextView {
        let tv = UITextView()
        tv.isScrollEnabled = false
        tv.backgroundColor = .clear
        tv.font = bodyFont()
        tv.adjustsFontForContentSizeCategory = true
        tv.textColor = .label
        tv.allowsEditingTextAttributes = true // B / I / U in the edit menu
        // Misspelled words are underlined; tapping one offers the fixes (UIKit's own replacements in
        // the edit menu). Spelling stays on even if a keyboard setting would turn it off here.
        tv.spellCheckingType = .yes
        tv.autocorrectionType = .default
        tv.textContainerInset = .zero
        tv.textContainer.lineFragmentPadding = 0
        tv.linkTextAttributes = [.foregroundColor: UIColor(named: "AccentColor") ?? .systemGreen, .underlineStyle: NSUnderlineStyle.single.rawValue]
        tv.typingAttributes = [.font: bodyFont(), .foregroundColor: UIColor.label]
        tv.delegate = context.coordinator
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        controller.textView = tv
        // Not during this layout pass: the HTML importer runs the main run loop, and a sheet laid out
        // again from inside its own layout throws (opening a draft with a forwarded email crashed).
        if !initialHTML.isEmpty {
            let html = initialHTML
            DispatchQueue.main.async { controller.load(html: html) }
        }
        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {}

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? UIScreen.main.bounds.width
        let fit = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: max(fit.height, 160))
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        let controller: RichTextController
        init(_ c: RichTextController) { controller = c }
        func textViewDidChange(_ textView: UITextView) {
            MainActor.assumeIsolated { controller.changed() }
        }
        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            MainActor.assumeIsolated {
                if range.length == 0, text == " " || text == "\n" {
                    controller.linkTyped(before: range.location)
                    return true
                }
                return text.count < 3 || !controller.pasteLink(text, in: range)
            }
        }
    }
}

/// Web addresses that become links by themselves, the same rules as lib/autolink.ts (keep in step):
/// only http(s):// or www. addresses; sentence punctuation and unmatched closing brackets stay outside.
enum Autolink {
    private static let address = try! NSRegularExpression(
        pattern: #"^(?:https?://(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?|www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[/?#][^\s<>"]*)?$"#,
        options: [.caseInsensitive])
    private static let openers = "([{<\"'“‘"
    private static let trailing = ".,;:!?'\"’”"
    private static let closers: [Character: Character] = [")": "(", "]": "[", "}": "{", ">": "<"]

    static func isAddress(_ s: String) -> Bool {
        address.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length)) != nil
    }

    static func href(_ s: String) -> URL? {
        URL(string: s.lowercased().hasPrefix("www.") ? "https://\(s)" : s)
    }

    /// The address that ends the text before `location`, with its range in UTF-16 units.
    static func before(_ text: NSString, at location: Int) -> (NSRange, URL)? {
        var start = location
        while start > 0 {
            let c = text.character(at: start - 1)
            if let u = Unicode.Scalar(c), CharacterSet.whitespacesAndNewlines.contains(u) { break }
            start -= 1
        }
        var word = text.substring(with: NSRange(location: start, length: location - start))
        while let f = word.first, openers.contains(f) {
            word.removeFirst()
            start += (String(f) as NSString).length
        }
        while let last = word.last {
            if trailing.contains(last) {
                word.removeLast()
            } else if let open = closers[last], word.filter({ $0 == open }).count < word.filter({ $0 == last }).count {
                word.removeLast()
            } else {
                break
            }
        }
        guard isAddress(word), let url = href(word) else { return nil }
        return (NSRange(location: start, length: (word as NSString).length), url)
    }

    /// A paste that is one address and nothing else.
    static func pasted(_ text: String) -> URL? {
        let s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty, s.rangeOfCharacter(from: .whitespacesAndNewlines) == nil, isAddress(s) else { return nil }
        return href(s)
    }
}

// MARK: HTML in and out

@MainActor
func bodyFont() -> UIFont { UIFont.preferredFont(forTextStyle: .body) }

extension UIFont {
    func adding(_ t: UIFontDescriptor.SymbolicTraits) -> UIFont {
        guard let d = fontDescriptor.withSymbolicTraits(fontDescriptor.symbolicTraits.union(t)) else { return self }
        return UIFont(descriptor: d, size: pointSize)
    }
    func removing(_ t: UIFontDescriptor.SymbolicTraits) -> UIFont {
        guard let d = fontDescriptor.withSymbolicTraits(fontDescriptor.symbolicTraits.subtracting(t)) else { return self }
        return UIFont(descriptor: d, size: pointSize)
    }
    func toggling(_ t: UIFontDescriptor.SymbolicTraits) -> UIFont {
        fontDescriptor.symbolicTraits.contains(t) ? removing(t) : adding(t)
    }
}

/// Email HTML (a draft, a snippet) as editable text in the system font, keeping bold, italic,
/// underline and links.
@MainActor
func attributedFrom(_ html: String) -> NSAttributedString {
    let base = bodyFont()
    guard !html.isEmpty,
          let parsed = try? NSAttributedString(
              data: Data("<meta charset=utf-8><span style=\"font-family:-apple-system\">\(html)</span>".utf8),
              options: [.documentType: NSAttributedString.DocumentType.html, .characterEncoding: String.Encoding.utf8.rawValue],
              documentAttributes: nil)
    else { return NSAttributedString(string: "", attributes: [.font: base, .foregroundColor: UIColor.label]) }
    let out = NSMutableAttributedString(string: parsed.string, attributes: [.font: base, .foregroundColor: UIColor.label])
    let all = NSRange(location: 0, length: parsed.length)
    parsed.enumerateAttributes(in: all) { attrs, r, _ in
        var f = base
        if let pf = attrs[.font] as? UIFont {
            if pf.fontDescriptor.symbolicTraits.contains(.traitBold) { f = f.adding(.traitBold) }
            if pf.fontDescriptor.symbolicTraits.contains(.traitItalic) { f = f.adding(.traitItalic) }
        }
        out.addAttribute(.font, value: f, range: r)
        if let link = attrs[.link] { out.addAttribute(.link, value: link, range: r) }
        if let u = attrs[.underlineStyle] as? Int, u != 0, attrs[.link] == nil { out.addAttribute(.underlineStyle, value: u, range: r) }
        if let s = attrs[.strikethroughStyle] as? Int, s != 0 { out.addAttribute(.strikethroughStyle, value: s, range: r) }
    }
    // The HTML importer ends every document with a newline.
    while out.string.hasSuffix("\n") { out.deleteCharacters(in: NSRange(location: out.length - 1, length: 1)) }
    return out
}

/// Text as email HTML: one <div> per line (as Gmail writes it), runs wrapped in b / i / u / s / a.
func htmlFrom(_ text: NSAttributedString) -> String {
    let ns = text.string as NSString
    var out = ""
    var start = 0
    while start <= ns.length {
        let lineRange = ns.lineRange(for: NSRange(location: min(start, ns.length), length: 0))
        var content = lineRange
        // Leave the line break itself out of the run.
        while content.length > 0, let last = ns.substring(with: NSRange(location: content.location + content.length - 1, length: 1)).unicodeScalars.first, CharacterSet.newlines.contains(last) {
            content.length -= 1
        }
        var line = ""
        if content.length > 0 {
            text.enumerateAttributes(in: content) { attrs, r, _ in
                var piece = escapeHTML(ns.substring(with: r))
                let traits = (attrs[.font] as? UIFont)?.fontDescriptor.symbolicTraits ?? []
                if traits.contains(.traitBold) { piece = "<b>\(piece)</b>" }
                if traits.contains(.traitItalic) { piece = "<i>\(piece)</i>" }
                if let u = attrs[.underlineStyle] as? Int, u != 0, attrs[.link] == nil { piece = "<u>\(piece)</u>" }
                if let s = attrs[.strikethroughStyle] as? Int, s != 0 { piece = "<s>\(piece)</s>" }
                if let link = attrs[.link] {
                    let href = (link as? URL)?.absoluteString ?? (link as? String) ?? ""
                    if !href.isEmpty { piece = "<a href=\"\(escapeHTML(href))\">\(piece)</a>" }
                }
                line += piece
            }
        }
        out += line.isEmpty ? "<div><br></div>" : "<div>\(line)</div>"
        if lineRange.location + lineRange.length >= ns.length { break }
        start = lineRange.location + lineRange.length
    }
    // Trailing empty lines carry nothing.
    while out.hasSuffix("<div><br></div>") { out.removeLast("<div><br></div>".count) }
    return out
}
