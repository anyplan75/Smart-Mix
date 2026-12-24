// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.

import UIKit

/// 저장된 현장 주소가 있으면 화면을 열고, 없으면 주소 입력 화면을 보여 줍니다.
final class RootViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 15 / 255, green: 17 / 255, blue: 21 / 255, alpha: 1)
        if let url = FieldAddress.savedURL() {
            showField(url)
        } else {
            showConnect()
        }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    func showConnect() {
        let connect = ConnectViewController()
        connect.onOpen = { [weak self] url in
            FieldAddress.save(url)
            self?.showField(url)
        }
        replaceChild(connect)
    }

    func showField(_ url: URL) {
        let field = FieldWebViewController(url: url)
        field.onChangeAddress = { [weak self] in
            self?.showConnect()
        }
        replaceChild(field)
    }

    private func replaceChild(_ child: UIViewController) {
        children.forEach {
            $0.willMove(toParent: nil)
            $0.view.removeFromSuperview()
            $0.removeFromParent()
        }
        addChild(child)
        child.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(child.view)
        NSLayoutConstraint.activate([
            child.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            child.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            child.view.topAnchor.constraint(equalTo: view.topAnchor),
            child.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        child.didMove(toParent: self)
    }
}
