// To / Cc / Bcc as bubbles: a typed address becomes a bubble on space, comma or return; delete on an
// empty field removes the last one; tap a bubble for Edit, Copy or Remove. People you have mail with
// are suggested while typing. In the composer the actions open in a popover that adds Move to To /
// Cc / Bcc, and a bubble held and dragged onto another of To, Cc and Bcc moves the person there
// (roadmap UI.16, the web's components/RecipientDrag.tsx).
import SwiftUI
import UIKit
import UniformTypeIdentifiers

extension UTType {
    /// A recipient's bubble being dragged inside the composer: the address only. A type of our own,
    /// declared in Info.plist, so text fields don't take the drop as typed text.
    static let recipient = UTType(exportedAs: "dev.angel.mail.recipient", conformingTo: .data)
}

struct RecipientField: View {
    var label: String
    @Binding var people: [Person]
    @Binding var text: String
    var suggestions: [Person]
    var trailing: AnyView? = nil
    var onChange: () -> Void = {}
    /// A × on each bubble (the meeting sheet's guests); the composer removes through the bubble's menu.
    var removable = false
    /// The composer's fields: a held bubble can be dragged out (`onLift` runs as it lifts: the composer
    /// shows Cc and Bcc), and people dragged onto this field arrive through `onDrop`.
    var onLift: (() -> Void)? = nil
    var onDrop: (([Person]) -> Void)? = nil
    /// The fields a bubble's actions offer to move it to ("Cc", "Bcc"), and the move.
    var moveTargets: [String] = []
    var onMove: ((Person, String) -> Void)? = nil
    @FocusState.Binding var focused: Bool
    @State private var targeted = false
    @State private var menuFor: String?

    /// The field starts with an invisible character, so delete on an "empty" field can be seen: it
    /// removes that character, and the last bubble goes instead.
    private static let mark = "\u{200B}"
    private var field: Binding<String> {
        Binding {
            Self.mark + text
        } set: { new in
            if !new.hasPrefix(Self.mark) && text.isEmpty {
                removeLast()
                text = ""
            } else {
                text = absorb(new.replacingOccurrences(of: Self.mark, with: ""))
            }
        }
    }

    private var matches: [Person] {
        let q = text.trimmingCharacters(in: .whitespaces).lowercased()
        guard q.count >= 1 else { return [] }
        let have = Set(people.map(\.id))
        return suggestions.filter { !have.contains($0.id) && ($0.email.lowercased().contains(q) || $0.name.lowercased().contains(q)) }.prefix(5).map { $0 }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if !label.isEmpty {
                    Text(label)
                        .foregroundStyle(.secondary)
                        .frame(minWidth: 30, alignment: .leading)
                }
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(people) { p in
                        let tint = validEmail(p.email) ? Brand.green : Color.red
                        HStack(spacing: 2) {
                            if onLift != nil {
                                // The composer: a tap opens the actions in a popover, and holding lifts the
                                // bubble to drag. (A Menu opens on touch-down, so nothing could be held.)
                                Button { menuFor = p.id } label: { bubble(p, tint) }
                                    .buttonStyle(.plain)
                                    .accessibilityHint("Hold and drag to move to another field")
                                    .popover(isPresented: Binding(get: { menuFor == p.id }, set: { if !$0 { menuFor = nil } })) {
                                        actions(p)
                                            .presentationCompactAdaptation(.popover)
                                    }
                                    .modifier(Liftable(person: p, tint: tint, onLift: onLift))
                            } else {
                                Menu {
                                    Text(p.email)
                                    Button { edit(p) } label: { Label("Edit", systemImage: "pencil") }
                                    Button { UIPasteboard.general.string = p.email } label: { Label("Copy Email", systemImage: "doc.on.doc") }
                                    Button(role: .destructive) { remove(p) } label: { Label("Remove", systemImage: "xmark") }
                                } label: {
                                    bubble(p, tint)
                                }
                            }
                            if removable {
                                Button { remove(p) } label: {
                                    Image(systemName: "xmark").font(.caption2.weight(.bold)).foregroundStyle(tint.opacity(0.7)).padding(.trailing, 9).padding(.leading, 3).padding(.vertical, 6)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Remove \(p.display)")
                            }
                        }
                        .background(tint.opacity(0.12), in: Capsule())
                    }
                    TextField(people.isEmpty ? "Name or email" : "", text: field)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.next)
                        .onSubmit { commit(leaving: false) }
                        .focused($focused)
                        .frame(minWidth: 120, minHeight: 26)
                }
                if let trailing { trailing }
            }
            .padding(.vertical, 10)
            if focused && !matches.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(matches) { p in
                        Button {
                            add([p])
                            text = ""
                        } label: {
                            HStack(spacing: 10) {
                                Avatar(person: p, size: 30)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(p.display).font(.subheadline.weight(.medium))
                                    Text(p.email).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                            }
                            .padding(.vertical, 6)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.bottom, 6)
            }
        }
        .background(targeted ? Brand.green.opacity(0.08) : .clear)
        .modifier(DropTarget(onDrop: onDrop, targeted: $targeted))
        .onChange(of: focused) { _, on in
            if !on { commit(leaving: true) }
        }
        .onChange(of: text) { _, _ in onChange() }
    }

    private func bubble(_ p: Person, _ tint: Color) -> some View {
        Text(p.name.isEmpty ? p.email : p.name)
            .font(.subheadline.weight(.medium))
            .lineLimit(1)
            .padding(.leading, 10)
            .padding(.trailing, removable ? 0 : 10)
            .padding(.vertical, 4)
            .foregroundStyle(tint)
            .contentShape(Capsule())
    }

    /// A bubble's actions in the composer: the address, Edit, Copy Email, Move to …, Remove.
    private func actions(_ p: Person) -> some View {
        let close = { menuFor = nil }
        return VStack(alignment: .leading, spacing: 0) {
            Text(p.email)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
            Divider()
            actionRow("Edit", "pencil") { close(); edit(p) }
            actionRow("Copy Email", "doc.on.doc") { close(); UIPasteboard.general.string = p.email }
            if let onMove {
                ForEach(moveTargets, id: \.self) { f in
                    actionRow("Move to \(f)", "arrow.right.circle") { close(); onMove(p, f) }
                }
            }
            actionRow("Remove", "xmark", destructive: true) { close(); remove(p) }
        }
        .frame(minWidth: 240)
    }

    private func actionRow(_ title: String, _ icon: String, destructive: Bool = false, _ go: @escaping () -> Void) -> some View {
        Button(role: destructive ? .destructive : nil, action: go) {
            HStack {
                Text(title)
                Spacer()
                Image(systemName: icon)
            }
            .foregroundStyle(destructive ? Color.red : Color.primary)
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// Complete addresses followed by a space, comma or semicolon become bubbles (typed or pasted);
    /// whatever comes after the last one stays in the field.
    private func absorb(_ typed: String) -> String {
        guard let cut = typed.lastIndex(where: { " ,;\n".contains($0) }) else { return typed }
        let head = String(typed[..<cut])
        let tail = String(typed[typed.index(after: cut)...])
        let found: [Person] = head.contains("<")
            ? parsePeople(head)
            : head.split(whereSeparator: { " ,;\n".contains($0) }).map { Person(name: "", email: String($0)) }
        guard !found.isEmpty, found.allSatisfy({ validEmail($0.email) }) else { return typed }
        add(found)
        return tail
    }

    private func add(_ ps: [Person]) {
        for p in ps where !people.contains(where: { $0.id == p.id }) { people.append(p) }
        Haptics.select()
        onChange()
    }

    /// Return makes bubbles of whatever was typed; leaving the field only of complete addresses.
    private func commit(leaving: Bool) {
        let found = parsePeople(text)
        guard !found.isEmpty, !leaving || found.allSatisfy({ validEmail($0.email) }) else { return }
        add(found)
        text = ""
    }

    private func remove(_ p: Person) {
        people.removeAll { $0.id == p.id }
        onChange()
    }

    private func removeLast() {
        guard !people.isEmpty else { return }
        people.removeLast()
        Haptics.tap()
        onChange()
    }

    private func edit(_ p: Person) {
        remove(p)
        text = p.full
        focused = true
    }
}

/// A bubble that can be held and dragged to another field; carries only the address.
private struct Liftable: ViewModifier {
    let person: Person
    let tint: Color
    let onLift: (() -> Void)?

    func body(content: Content) -> some View {
        if let onLift {
            content.onDrag {
                onLift()
                let item = NSItemProvider()
                let email = person.email
                item.registerDataRepresentation(forTypeIdentifier: UTType.recipient.identifier, visibility: .ownProcess) { done in
                    done(Data(email.utf8), nil)
                    return nil
                }
                return item
            } preview: {
                Text(person.name.isEmpty ? person.email : person.name)
                    .font(.subheadline.weight(.medium))
                    .lineLimit(1)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .foregroundStyle(tint)
                    .background(tint.opacity(0.12), in: Capsule())
            }
        } else {
            content
        }
    }
}

/// The field as a place to drop a bubble: tinted while one is over it.
private struct DropTarget: ViewModifier {
    let onDrop: (([Person]) -> Void)?
    @Binding var targeted: Bool

    func body(content: Content) -> some View {
        if let onDrop {
            content.onDrop(of: [.recipient], isTargeted: $targeted) { items in
                for item in items {
                    _ = item.loadDataRepresentation(for: .recipient) { data, _ in
                        guard let data, let email = String(data: data, encoding: .utf8), validEmail(email) else { return }
                        DispatchQueue.main.async { onDrop([Person(name: "", email: email)]) }
                    }
                }
                return true
            }
        } else {
            content
        }
    }
}

/// Lays children out left to right and wraps, like the bubbles in a mail app's To field.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for (i, s) in subviews.enumerated() {
            let last = i == subviews.count - 1
            var size = s.sizeThatFits(.unspecified)
            if last { size.width = max(size.width, 120) }
            size.width = min(size.width, width)
            if x > 0 && x + size.width > width {
                y += line + lineSpacing
                x = 0
                line = 0
            }
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x)
        }
        return CGSize(width: proposal.width ?? widest, height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for (i, s) in subviews.enumerated() {
            let last = i == subviews.count - 1
            var size = s.sizeThatFits(.unspecified)
            size.width = min(size.width, bounds.width)
            if last { size.width = max(min(size.width, bounds.width), 120) }
            if x > bounds.minX && x + size.width > bounds.maxX {
                y += line + lineSpacing
                x = bounds.minX
                line = 0
            }
            // The text field takes the rest of its line.
            let w = last ? bounds.maxX - x : size.width
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: w, height: size.height))
            x += size.width + spacing
            line = max(line, size.height)
        }
    }
}
