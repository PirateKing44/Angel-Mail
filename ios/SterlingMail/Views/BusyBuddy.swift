// The busy envelope: a tiny winged envelope that hops while a tap is still working on the server,
// pops a check when it's done and wobbles when it fails. The same character and the same timing as
// the web app (components/Busy.tsx, lib/busy.ts): it shows only after 300 ms, stays at least 600 ms,
// and Reduce Motion turns the hopping into a soft glow. APIClient reports every request that
// changes something; reads ask for it when the owner is waiting on them.
import SwiftUI
import UIKit

@MainActor @Observable
final class Busy {
    static let shared = Busy()

    static let showAfter = 0.3
    static let minVisible = 0.6
    static let doneFor = 0.75
    static let failFor = 0.95

    enum Phase { case idle, working, done, failed }

    private(set) var phase: Phase = .idle
    /// When the current phase started showing (drives the animation clock).
    private(set) var phaseStart = Date.distantPast
    private var running = 0
    private var startedAt = Date.distantPast
    private var shownAt = Date.distantPast
    private var failed = false
    private var wake: Task<Void, Never>?

    func start() {
        let now = Date.now
        switch phase {
        case .done, .failed:
            // New work during the flourish brings the envelope straight back to work.
            running += 1
            failed = false
            startedAt = now
            show(.working, at: now)
            shownAt = now
        case .idle:
            if running == 0 {
                startedAt = now
                failed = false
            }
            running += 1
        case .working:
            running += 1
        }
        settle()
    }

    func finish(ok: Bool) {
        running = max(0, running - 1)
        if !ok { failed = true }
        settle()
    }

    private func show(_ p: Phase, at t: Date) {
        phase = p
        phaseStart = t
    }

    private func settle() {
        let now = Date.now
        for _ in 0..<4 {
            switch phase {
            case .idle:
                if running > 0, now.timeIntervalSince(startedAt) >= Self.showAfter {
                    shownAt = startedAt.addingTimeInterval(Self.showAfter)
                    show(.working, at: now)
                    if Self.reduceMotion == false { Haptics.select() }
                    continue
                }
            case .working:
                if running == 0, now.timeIntervalSince(shownAt) >= Self.minVisible {
                    show(failed ? .failed : .done, at: now)
                    if failed { Haptics.warn() }
                    continue
                }
            case .done, .failed:
                if now.timeIntervalSince(phaseStart) >= (phase == .done ? Self.doneFor : Self.failFor) {
                    phase = .idle
                    running = 0
                    failed = false
                    continue
                }
            }
            break
        }
        schedule(now)
    }

    private func schedule(_ now: Date) {
        wake?.cancel()
        let at: Date? = switch phase {
        case .idle: running > 0 ? startedAt.addingTimeInterval(Self.showAfter) : nil
        case .working: running == 0 ? shownAt.addingTimeInterval(Self.minVisible) : nil
        case .done: phaseStart.addingTimeInterval(Self.doneFor)
        case .failed: phaseStart.addingTimeInterval(Self.failFor)
        }
        guard let at else { return }
        let wait = max(0, at.timeIntervalSince(now)) + 0.005
        wake = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled else { return }
            self?.settle()
        }
    }

    private static var reduceMotion: Bool { UIAccessibility.isReduceMotionEnabled }

    // MARK: the overlay window

    private var window: UIWindow?

    /// A window of its own above everything (sheets included) that never takes a touch.
    func install() {
        guard window == nil, let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        let host = UIHostingController(rootView: BusyOverlay())
        host.view.backgroundColor = .clear
        let w = PassThroughWindow(windowScene: scene)
        w.windowLevel = .alert + 1
        w.rootViewController = host
        w.isUserInteractionEnabled = false
        w.isHidden = false
        window = w
    }
}

private final class PassThroughWindow: UIWindow {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }
}

/// Top right, just under the bar: beside the large title on the Inbox and the subject in a
/// conversation, clear of the buttons the owner is about to tap and of the keyboard.
private struct BusyOverlay: View {
    @State private var busy = Busy.shared

    var body: some View {
        VStack {
            if busy.phase != .idle {
                BusyBuddy(phase: busy.phase, since: busy.phaseStart)
                    .frame(width: 50, height: 50)
                    .glassEffect(.regular, in: .circle)
                    .shadow(color: .black.opacity(0.12), radius: 10, y: 4)
                    .transition(.scale(scale: 0.5).combined(with: .opacity))
                    .accessibilityElement()
                    .accessibilityLabel(busy.phase == .failed ? "That didn't work" : busy.phase == .done ? "Done" : "Working")
            }
            Spacer()
        }
        .padding(.top, 60)
        .padding(.trailing, 16)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .animation(.spring(response: 0.3, dampingFraction: 0.6), value: busy.phase == .idle)
    }
}

/// The envelope itself, drawn in a 64 × 64 box like the web's SVG and animated by the clock, so
/// every phase plays the same way each time.
struct BusyBuddy: View {
    var phase: Busy.Phase
    var since: Date
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let green = Color(red: 0, green: 0x4D / 255, blue: 0x2B / 255)
    private static let cream = Color(red: 0xFD / 255, green: 0xFB / 255, blue: 0xF7 / 255)
    private static let gold = Color(red: 0xB8 / 255, green: 0x90 / 255, blue: 0x1C / 255)
    private static let wing = Color(red: 0xF3 / 255, green: 0xE4 / 255, blue: 0xB4 / 255)
    private static let cheek = Color(red: 0xE9 / 255, green: 0xB9 / 255, blue: 0xA4 / 255)
    private static let danger = Color(red: 0xB4 / 255, green: 0x23 / 255, blue: 0x18 / 255)

    var body: some View {
        TimelineView(.animation) { tl in
            let t = tl.date.timeIntervalSince(since)
            GeometryReader { g in
                let s = min(g.size.width, g.size.height) / 64
                scene(t)
                    .frame(width: 64, height: 64)
                    .scaleEffect(s, anchor: .topLeading)
            }
        }
    }

    @ViewBuilder
    private func scene(_ t: Double) -> some View {
        let working = phase == .working
        let still = reduceMotion
        // Hop: up and down every 0.62 s, squashing as it lands.
        let hopPhase = (t.truncatingRemainder(dividingBy: 0.62)) / 0.62
        let lift = working && !still ? sin(hopPhase * .pi) : 0
        let squash = working && !still ? 1 + 0.06 * cos(hopPhase * 2 * .pi) : 1
        // Wings flap 3 times a second.
        let flap = working && !still ? sin(t * 2 * .pi / 0.32) * 24 : phase == .failed ? -18 : 0
        // Blink now and then.
        let blink = working && !still && (t.truncatingRemainder(dividingBy: 2.6)) > 2.4 ? 0.1 : phase == .failed ? 0.35 : 1
        // Fail: a worried wobble that settles.
        let wobble = phase == .failed && !still ? sin(min(t, 0.6) / 0.6 * 4 * .pi) * 13 * max(0, 1 - t / 0.6) : 0
        // Done: the envelope tucks away as the check pops.
        let tuck = phase == .done ? max(0, 1 - t / 0.2) : 1
        let glow = working && still ? 0.75 + 0.25 * cos(t * 2 * .pi / 1.4) : 1
        let fade = phase == .done ? out(t, Busy.doneFor) : phase == .failed ? out(t, Busy.failFor) : 1

        ZStack(alignment: .topLeading) {
            Ellipse()
                .fill(Self.green.opacity(0.14))
                .frame(width: 24, height: 5.2)
                .scaleEffect(x: 1 - 0.38 * lift, y: 1)
                .opacity((1 - 0.45 * lift) * tuck)
                .position(x: 32, y: 57)

            envelope(blink: blink, flap: flap)
                .scaleEffect(x: 2 - squash, y: squash, anchor: UnitPoint(x: 0.5, y: 46 / 64))
                .rotationEffect(.degrees(wobble - 4 * lift), anchor: UnitPoint(x: 0.5, y: 46 / 64))
                .offset(y: -7 * lift)
                .scaleEffect(0.3 + 0.7 * tuck, anchor: .center)
                .opacity(tuck * glow)

            if phase == .done {
                check(t)
                puff(t)
            }
            if phase == .failed {
                oops(t)
            }
        }
        .frame(width: 64, height: 64, alignment: .topLeading)
        .opacity(fade)
    }

    /// Holds, then fades over the last 22% (like the web's busy-out).
    private func out(_ t: Double, _ total: Double) -> Double {
        let p = t / total
        return p < 0.78 ? 1 : max(0, 1 - (p - 0.78) / 0.22)
    }

    private func envelope(blink: Double, flap: Double) -> some View {
        ZStack(alignment: .topLeading) {
            WingShape(left: true)
                .fill(Self.wing)
                .overlay(WingShape(left: true).stroke(Self.green, style: StrokeStyle(lineWidth: 2, lineJoin: .round)))
                .rotationEffect(.degrees(flap), anchor: UnitPoint(x: 15.5 / 64, y: 32 / 64))
            WingShape(left: false)
                .fill(Self.wing)
                .overlay(WingShape(left: false).stroke(Self.green, style: StrokeStyle(lineWidth: 2, lineJoin: .round)))
                .rotationEffect(.degrees(-flap), anchor: UnitPoint(x: 48.5 / 64, y: 32 / 64))
            RoundedRectangle(cornerRadius: 5)
                .fill(Self.cream)
                .overlay(RoundedRectangle(cornerRadius: 5).stroke(Self.green, lineWidth: 2.6))
                .frame(width: 35, height: 24)
                .offset(x: 14.5, y: 22)
            Path { p in
                p.move(to: CGPoint(x: 16.5, y: 24.5))
                p.addQuadCurve(to: CGPoint(x: 47.5, y: 24.5), control: CGPoint(x: 32, y: 37))
            }
            .stroke(Self.green, style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
            HeartShape()
                .fill(Self.gold)
                .frame(width: 7.4, height: 6.4)
                .offset(x: 28.3, y: 27.4)
            ForEach([25.5, 38.5], id: \.self) { x in
                Circle().fill(Self.green).frame(width: 3.6, height: 3.6)
                    .scaleEffect(x: 1, y: blink)
                    .offset(x: x - 1.8, y: 38.5 - 1.8)
            }
            Path { p in
                p.move(to: CGPoint(x: 29.6, y: 41.2))
                p.addQuadCurve(to: CGPoint(x: 34.4, y: 41.2), control: CGPoint(x: 32, y: 43.4))
            }
            .stroke(Self.green, style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
            .scaleEffect(x: 1, y: phase == .failed ? -1 : 1, anchor: UnitPoint(x: 0.5, y: 42.3 / 64))
            ForEach([22.4, 41.6], id: \.self) { x in
                Circle().fill(Self.cheek.opacity(0.8)).frame(width: 3.4, height: 3.4).offset(x: x - 1.7, y: 41.6 - 1.7)
            }
        }
        .frame(width: 64, height: 64, alignment: .topLeading)
    }

    private func pop(_ t: Double, delay: Double = 0) -> Double {
        if reduceMotion { return 1 }
        let p = min(1, max(0, (t - delay) / 0.42))
        // Overshoots a little, like cubic-bezier(.34, 1.7, .64, 1).
        return 1 + 2.4 * pow(p - 1, 3) + 1.4 * pow(p - 1, 2)
    }

    private func check(_ t: Double) -> some View {
        ZStack {
            Circle().fill(Self.green)
            Path { p in
                p.move(to: CGPoint(x: 9.5, y: 17.5))
                p.addLine(to: CGPoint(x: 14.5, y: 22.5))
                p.addLine(to: CGPoint(x: 24.5, y: 11.5))
            }
            .stroke(Self.cream, style: StrokeStyle(lineWidth: 3.6, lineCap: .round, lineJoin: .round))
        }
        .frame(width: 34, height: 34)
        .scaleEffect(pop(t))
        .position(x: 32, y: 32)
    }

    private func puff(_ t: Double) -> some View {
        let p = min(1, t / 0.6)
        let dots: [(Double, Double, Double)] = [(32, 9, 2.2), (53, 20, 1.8), (55, 44, 2), (11, 20, 1.8), (9, 44, 2), (32, 55, 1.6)]
        let spread = reduceMotion ? 1 : 0.35 + 0.9 * p
        return ZStack(alignment: .topLeading) {
            ForEach(dots.indices, id: \.self) { i in
                let (x, y, r) = dots[i]
                Circle().fill(Self.gold)
                    .frame(width: r * 2, height: r * 2)
                    .position(x: 32 + (x - 32) * spread, y: 32 + (y - 32) * spread)
            }
        }
        .frame(width: 64, height: 64, alignment: .topLeading)
        .opacity(reduceMotion ? 0 : p < 0.35 ? p / 0.35 : 1 - (p - 0.35) / 0.65)
    }

    private func oops(_ t: Double) -> some View {
        ZStack {
            Circle().fill(Self.danger)
            Text("!").font(.system(size: 10, weight: .heavy)).foregroundStyle(.white)
        }
        .frame(width: 14, height: 14)
        .scaleEffect(pop(t, delay: 0.1))
        .position(x: 52, y: 14)
    }
}

/// A small feathered wing on the envelope's side (the web's busy-wing paths).
private struct WingShape: Shape {
    var left: Bool
    func path(in rect: CGRect) -> Path {
        var p = Path()
        func pt(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: left ? x : 64 - x, y: y) }
        p.move(to: pt(15.5, 28.5))
        p.addCurve(to: pt(2.5, 21.5), control1: pt(12, 23.5), control2: pt(7, 20.5))
        p.addCurve(to: pt(5.5, 27.6), control1: pt(2.5, 24.5), control2: pt(3.5, 26.5))
        p.addCurve(to: pt(8.4, 31.6), control1: pt(4.6, 29.6), control2: pt(5.6, 31))
        p.addCurve(to: pt(15.5, 35.2), control1: pt(8, 33.4), control2: pt(9.8, 34.8))
        p.closeSubpath()
        return p
    }
}

/// The gold wax-seal heart where the flap meets.
private struct HeartShape: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        let w = r.width, h = r.height
        p.move(to: CGPoint(x: r.minX + w / 2, y: r.maxY))
        p.addCurve(to: CGPoint(x: r.minX, y: r.minY + h * 0.3), control1: CGPoint(x: r.minX + w * 0.15, y: r.minY + h * 0.72), control2: CGPoint(x: r.minX, y: r.minY + h * 0.52))
        p.addArc(center: CGPoint(x: r.minX + w * 0.25, y: r.minY + h * 0.3), radius: w * 0.25, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
        p.addArc(center: CGPoint(x: r.minX + w * 0.75, y: r.minY + h * 0.3), radius: w * 0.25, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
        p.addCurve(to: CGPoint(x: r.minX + w / 2, y: r.maxY), control1: CGPoint(x: r.maxX, y: r.minY + h * 0.52), control2: CGPoint(x: r.minX + w * 0.85, y: r.minY + h * 0.72))
        return p
    }
}

#Preview {
    HStack(spacing: 24) {
        BusyBuddy(phase: .working, since: .now).frame(width: 120, height: 120)
        BusyBuddy(phase: .failed, since: .now).frame(width: 120, height: 120)
    }
}
