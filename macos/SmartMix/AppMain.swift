// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.

import Cocoa
import WebKit

private let appDelegate = AppDelegate()

@main
enum AppMain {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        app.delegate = appDelegate
        app.run()
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    private var window: NSWindow?
    private var webView: WKWebView?
    private let engine = EngineHost()
    private let status = NSTextField(labelWithString: "현장 엔진을 켜는 중…")

    func applicationDidFinishLaunching(_ notification: Notification) {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Smart Mix"
        window.minSize = NSSize(width: 960, height: 640)
        let pageColor = NSColor(srgbRed: 15 / 255, green: 17 / 255, blue: 21 / 255, alpha: 1)
        window.backgroundColor = pageColor
        window.center()

        let container = NSView(frame: window.contentView!.bounds)
        container.autoresizingMask = [.width, .height]
        status.alignment = .center
        status.textColor = .white
        status.font = .systemFont(ofSize: 16)
        status.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(status)
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: container.centerYAnchor),
        ])
        window.contentView = container
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.window = window

        engine.ensureRunning { [weak self] result in
            guard let self else { return }
            switch result {
            case .success:
                self.showWeb()
            case .failure(let error):
                self.status.stringValue = error.localizedDescription
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        engine.stopIfStartedByApp()
    }

    private func showWeb() {
        guard let window, let container = window.contentView else { return }
        status.removeFromSuperview()
        let web = WKWebView(frame: container.bounds, configuration: WKWebViewConfiguration())
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        container.addSubview(web)
        web.load(URLRequest(url: EngineHost.fieldURL))
        webView = web
    }
}
