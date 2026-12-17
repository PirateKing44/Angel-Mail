// One email's HTML in a web view that never scrolls by itself: the conversation's native scroll
// view does, and the view grows to the email's height. Links open in an in-app Safari sheet,
// mailto: in the composer. Quoted history hides behind •••.
import SwiftUI
import WebKit

struct EmailBody: View {
    var html: String
    @State private var height: CGFloat = 60
    @State private var showQuote = false
    @Environment(Router.self) private var router
    @Environment(\.colorScheme) private var scheme

    private var hasQuote: Bool {
        html.range(of: #"class="?gmail_quote|<blockquote"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            EmailWebView(html: html, dark: scheme == .dark, showQuote: showQuote, height: $height) { router.open($0) }
                .frame(height: height)
            if hasQuote {
                Button {
                    withAnimation(.snappy) { showQuote.toggle() }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.footnote.weight(.bold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(.quaternary, in: Capsule())
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel(showQuote ? "Hide quoted text" : "Show quoted text")
            }
        }
    }
}

/// Emails written as plain prose follow dark mode; designed ones (tables, their own colours) keep
/// their light page, the way Apple Mail shows them.
func emailIsDesigned(_ html: String) -> Bool {
    html.range(of: #"<table|bgcolor|background(-color)?\s*:|[^-]color\s*:"#, options: [.regularExpression, .caseInsensitive]) != nil
}

struct EmailWebView: UIViewRepresentable {
    var html: String
    var dark: Bool
    var showQuote: Bool
    @Binding var height: CGFloat
    var onLink: (URL) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default() // the session cookie, for pictures from the attachment route
        config.dataDetectorTypes = [.phoneNumber, .address, .calendarEvent]
        // The email's own scripts never run: it is shown under the server's address with the session
        // cookie (for pictures from the attachment route), so a script in it could act as the owner.
        // The app's sizing script runs in its own world (.defaultClient), which this switch doesn't touch.
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.userContentController.add(context.coordinator, contentWorld: .defaultClient, name: "size")
        // Measures the email and posts its height. An email laid out wider than the screen (a
        // newsletter's fixed 600px table) is scaled down to the screen's width as a whole, the way
        // Apple Mail shows it, since the view doesn't scroll sideways (2026-11-17: it ran off the right).
        let script = """
        (function(){
          const post = () => {
            const b = document.body; if (!b) return;
            const s = b.style;
            s.transform = ''; s.transformOrigin = ''; s.width = ''; s.boxSizing = '';
            const view = document.documentElement.clientWidth;
            const wide = Math.max(document.documentElement.scrollWidth, b.scrollWidth);
            let scale = 1;
            if (view > 0 && wide > view + 1) {
              scale = view / wide;
              s.boxSizing = 'border-box'; s.width = wide + 'px';
              s.transformOrigin = '0 0'; s.transform = 'scale(' + scale + ')';
            }
            const r = document.createRange(); r.selectNodeContents(b);
            const h = Math.max(b.scrollHeight * scale, r.getBoundingClientRect().bottom);
            window.webkit.messageHandlers.size.postMessage(Math.ceil(h));
          };
          new ResizeObserver(post).observe(document.documentElement);
          document.addEventListener('load', post, true);
          window.addEventListener('load', post);
          [50, 200, 600, 1500, 4000].forEach(ms => setTimeout(post, ms));
          post();
        })();
        """
        config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        load(web, context: context)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.loaded != key {
            load(web, context: context)
        } else if context.coordinator.quote != showQuote {
            context.coordinator.quote = showQuote
            web.evaluateJavaScript("document.body.classList.toggle('quotes', \(showQuote))", in: nil, in: .defaultClient)
        }
    }

    private var key: String { "\(html.hashValue)|\(dark)" }

    private func load(_ web: WKWebView, context: Context) {
        context.coordinator.loaded = key
        context.coordinator.quote = showQuote
        context.coordinator.loading = true
        web.loadHTMLString(document, baseURL: APIClient.origin)
    }

    private var document: String {
        let designed = emailIsDesigned(html)
        let adapt = dark && !designed
        let text = adapt ? "#ECEBE6" : "#1D1D1F"
        let link = adapt ? "#5CB88A" : "#004D2B"
        let page = designed && dark ? "background:#FFFFFF;border-radius:12px;padding:12px;" : ""
        return """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
        <meta name="color-scheme" content="\(adapt ? "dark" : "light")">
        <style>
          html{-webkit-text-size-adjust:100%;overflow-x:hidden}
          body{margin:0;display:flow-root;font:-apple-system-body;font-size:16px;line-height:1.45;color:\(text);word-wrap:break-word;overflow-wrap:anywhere;\(page)}
          img{max-width:100%;height:auto} table{max-width:100%!important}
          blockquote{margin:0 0 0 .4em;padding-left:.8em;border-left:2px solid #c9c6bd;color:#8a867d}
          pre{white-space:pre-wrap} a{color:\(link)}
          body:not(.quotes) .gmail_quote, body:not(.quotes) blockquote[type=cite], body:not(.quotes) > blockquote:last-child{display:none}
        </style></head><body class="\(showQuote ? "quotes" : "")">\(html)</body></html>
        """
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var parent: EmailWebView
        var loaded = ""
        var quote = false
        var loading = false
        init(_ parent: EmailWebView) { self.parent = parent }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let h = message.body as? Double ?? (message.body as? Int).map(Double.init) else { return }
            let new = max(24, CGFloat(h) + 2)
            if abs(new - parent.height) > 1 {
                DispatchQueue.main.async { self.parent.height = new }
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.allow) }
            if action.navigationType == .linkActivated {
                parent.onLink(url)
                return decisionHandler(.cancel)
            }
            // The email itself (our own loadHTMLString) and its frames load; anything else that tries
            // to replace it on its own (redirects, refresh tags) is dropped.
            if action.targetFrame?.isMainFrame == false { return decisionHandler(.allow) }
            if loading {
                loading = false
                return decisionHandler(.allow)
            }
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url { parent.onLink(url) }
            return nil
        }

        // Long-press on a link: the system preview, opening in our Safari sheet when tapped.
        func webView(_ webView: WKWebView, contextMenuForElement elementInfo: WKContextMenuElementInfo, completionHandler: @escaping @MainActor (UIContextMenuConfiguration?) -> Void) {
            completionHandler(nil)
        }
    }
}
