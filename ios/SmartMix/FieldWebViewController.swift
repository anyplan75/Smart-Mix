// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.
//
// 맥 엔진이 보여 주는 현장 화면을 그대로 엽니다.
// 콘솔 제어·분석은 이 앱이 하지 않습니다.

import UIKit
import WebKit

final class FieldWebViewController: UIViewController, WKNavigationDelegate {
    var onChangeAddress: (() -> Void)?

    private let url: URL
    private let webView: WKWebView
    private let status = UILabel()

    init(url: URL) {
        self.url = url
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        self.webView = WKWebView(frame: .zero, configuration: config)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 15 / 255, green: 17 / 255, blue: 21 / 255, alpha: 1)

        let bar = UIView()
        bar.backgroundColor = UIColor(red: 15 / 255, green: 17 / 255, blue: 21 / 255, alpha: 1)
        bar.translatesAutoresizingMaskIntoConstraints = false

        let change = UIButton(type: .system)
        change.setTitle("주소", for: .normal)
        change.setTitleColor(UIColor(red: 0.4, green: 0.85, blue: 0.9, alpha: 1), for: .normal)
        change.addTarget(self, action: #selector(changeAddress), for: .touchUpInside)
        change.translatesAutoresizingMaskIntoConstraints = false

        status.text = url.host ?? url.absoluteString
        status.font = .systemFont(ofSize: 13)
        status.textColor = UIColor(white: 0.7, alpha: 1)
        status.translatesAutoresizingMaskIntoConstraints = false

        webView.navigationDelegate = self
        webView.backgroundColor = view.backgroundColor
        webView.isOpaque = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(bar)
        bar.addSubview(change)
        bar.addSubview(status)
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 36),
            change.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 12),
            change.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            status.leadingAnchor.constraint(equalTo: change.trailingAnchor, constant: 12),
            status.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            webView.topAnchor.constraint(equalTo: bar.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        webView.load(URLRequest(url: url))
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    @objc private func changeAddress() {
        onChangeAddress?()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showLoadError()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showLoadError()
    }

    private func showLoadError() {
        let alert = UIAlertController(
            title: "현장 화면에 연결하지 못했습니다",
            message: "맥에서 엔진이 켜져 있는지, 같은 와이파이인지 확인한 뒤 주소를 다시 넣으세요.",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "주소 바꾸기", style: .default) { [weak self] _ in
            self?.onChangeAddress?()
        })
        alert.addAction(UIAlertAction(title: "다시 시도", style: .cancel) { [weak self] _ in
            guard let self else { return }
            self.webView.load(URLRequest(url: self.url))
        })
        present(alert, animated: true)
    }
}
