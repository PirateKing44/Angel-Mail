// Row swipes with a shorter pull than List's own full swipe, which needs most of the row's width
// (2026-10-25: "a little less effort"). One pan handles both sides, so they never fight:
// left = Done, right = Unsubscribe (the owner's directions). The row follows the finger over a strip;
// past `trigger` the strip turns the action's colour, and letting go there (or flicking) does the
// action. Letting go earlier springs back.
import SwiftUI
import UIKit

struct RowSwipe {
    var title: String
    var systemImage: String
    var tint: Color
    /// Returns false when nothing happened (look-only mode, unsubscribe in Spam): the row springs back.
    var action: () -> Bool
}

extension View {
    /// `left` runs on a swipe to the left, `right` on a swipe to the right; nil means that side doesn't move.
    func rowSwipes(left: RowSwipe?, right: RowSwipe?) -> some View {
        modifier(RowSwipes(left: left, right: right))
    }
}

private struct RowSwipes: ViewModifier {
    var left: RowSwipe?
    var right: RowSwipe?

    /// A quarter of the row (100 pt on an iPhone 17 Pro), never less than the web's 96 px.
    private static let fraction: CGFloat = 0.25
    private static let flick: CGFloat = 700 // points per second

    /// The row's insets in the list, so the strip and the cover reach the cell's edges.
    private let inset = EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 16)

    @State private var dx: CGFloat = 0
    @State private var armed = false
    @State private var width: CGFloat = 400

    private var trigger: CGFloat { max(96, width * Self.fraction) }
    /// The action on the side being revealed.
    private var current: RowSwipe? { dx < 0 ? left : dx > 0 ? right : nil }

    func body(content: Content) -> some View {
        content
            .background {
                // Covers the strip while the row slides; the list itself is cream.
                if dx != 0 { Brand.cream.padding(-1).padding(negative: inset) }
            }
            .offset(x: dx)
            .background { if let current { strip(current) } }
            .onGeometryChange(for: CGFloat.self) { $0.size.width + inset.leading + inset.trailing } action: { width = $0 }
            .gesture(HorizontalPan(left: left != nil, right: right != nil, changed: changed, ended: ended))
            // Undo puts the same row back with its state, still slid off: bring it home.
            .onAppear {
                dx = 0
                armed = false
            }
    }

    private func strip(_ s: RowSwipe) -> some View {
        ZStack(alignment: dx < 0 ? .trailing : .leading) {
            Rectangle().fill(armed ? s.tint : Color(.systemGray4))
            Label(s.title, systemImage: s.systemImage)
                .labelStyle(.iconOnly)
                .font(.title3.weight(.semibold))
                .foregroundStyle(.white)
                .scaleEffect(armed ? 1.15 : 0.9)
                .opacity(min(1, abs(dx) / 60))
                .padding(.horizontal, 28)
        }
        .padding(negative: inset)
        .animation(.snappy(duration: 0.18), value: armed)
        .accessibilityHidden(true)
    }

    private func changed(_ x: CGFloat) {
        dx = x < 0 ? (left == nil ? 0 : x) : (right == nil ? 0 : x)
        let now = abs(dx) >= trigger
        if now != armed {
            armed = now
            Haptics.select()
        }
    }

    private func ended(_ x: CGFloat, _ velocity: CGFloat) {
        let side = x < 0 ? left : x > 0 ? right : nil
        let go = abs(x) >= trigger || (abs(x) > 50 && abs(velocity) > Self.flick && (velocity < 0) == (x < 0))
        guard let side, go else {
            withAnimation(.spring(duration: 0.3, bounce: 0.2)) { dx = 0 }
            armed = false
            return
        }
        armed = true
        withAnimation(.easeOut(duration: 0.16)) { dx = (x < 0 ? -1 : 1) * (width + 40) } completion: {
            // From here the list closes the gap, the way the long-press menu's actions do.
            if !withAnimation(.smooth(duration: 0.3), side.action) {
                withAnimation(.spring(duration: 0.3, bounce: 0.2)) { dx = 0 }
            }
            armed = false
        }
    }
}

private extension View {
    func padding(negative e: EdgeInsets) -> some View {
        padding(EdgeInsets(top: -e.top, leading: -e.leading, bottom: -e.bottom, trailing: -e.trailing))
    }
}

/// A pan that only starts on a mostly horizontal drag towards a side that has an action, so the
/// list still scrolls and taps and the long-press menu still work.
private struct HorizontalPan: UIGestureRecognizerRepresentable {
    var left: Bool
    var right: Bool
    var changed: (CGFloat) -> Void
    var ended: (_ x: CGFloat, _ velocity: CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        updateUIGestureRecognizer(pan, context: context)
        return pan
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) {
        context.coordinator.left = left
        context.coordinator.right = right
        pan.isEnabled = left || right
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        let x = pan.translation(in: nil).x
        switch pan.state {
        case .began, .changed: changed(x)
        case .ended: ended(x, pan.velocity(in: nil).x)
        case .cancelled, .failed: ended(0, 0)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var left = false
        var right = false

        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard let pan = g as? UIPanGestureRecognizer else { return false }
            let v = pan.velocity(in: nil)
            guard abs(v.x) > abs(v.y) * 1.2 else { return false }
            return v.x < 0 ? left : right
        }

        // iOS 26 adds a back swipe that starts anywhere in the content, a rightward pan. On iOS 26.6
        // it claims rightward drags even on the Inbox, where there is nothing to go back to, and
        // swipe right (Unsubscribe) never fired on the owner's iPhone while swipe left did. Other
        // pans outside the list's own scrolling wait for this one, which fails at once unless the
        // drag is sideways towards a side with an action. Only pans: the long-press menu and taps
        // must not wait.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && !(other.view is UIScrollView)
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && !(other.view is UIScrollView)
        }
    }
}
