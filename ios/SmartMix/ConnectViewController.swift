// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.

import UIKit

/// 맥 설정 화면에 나온 현장 주소를 받아 연결합니다.
final class ConnectViewController: UIViewController, UITextFieldDelegate {
    var onOpen: ((URL) -> Void)?

    private let field = UITextField()
    private let hint = UILabel()
    private let errorLabel = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 15 / 255, green: 17 / 255, blue: 21 / 255, alpha: 1)

        let title = UILabel()
        title.text = "Smart Mix"
        title.font = .systemFont(ofSize: 28, weight: .semibold)
        title.textColor = .white
        title.textAlignment = .center

        hint.text = "맥에서 현장 엔진을 켠 뒤, 설정 화면에 나온 아이패드 주소를 넣으세요.\n예: 192.168.0.10"
        hint.font = .systemFont(ofSize: 16)
        hint.textColor = UIColor(white: 0.78, alpha: 1)
        hint.numberOfLines = 0
        hint.textAlignment = .center

        field.placeholder = "맥 주소 또는 http://주소:43200"
        field.text = FieldAddress.savedURL()?.absoluteString
        field.keyboardType = .URL
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.returnKeyType = .go
        field.delegate = self
        field.borderStyle = .roundedRect
        field.backgroundColor = UIColor(white: 0.16, alpha: 1)
        field.textColor = .white
        field.font = .systemFont(ofSize: 18)

        let button = UIButton(type: .system)
        button.setTitle("현장 화면 열기", for: .normal)
        button.titleLabel?.font = .systemFont(ofSize: 18, weight: .semibold)
        button.backgroundColor = UIColor(red: 0.13, green: 0.55, blue: 0.62, alpha: 1)
        button.setTitleColor(.white, for: .normal)
        button.layer.cornerRadius = 10
        button.addTarget(self, action: #selector(openTapped), for: .touchUpInside)

        errorLabel.textColor = UIColor(red: 1, green: 0.45, blue: 0.4, alpha: 1)
        errorLabel.font = .systemFont(ofSize: 14)
        errorLabel.numberOfLines = 0
        errorLabel.textAlignment = .center

        let stack = UIStackView(arrangedSubviews: [title, hint, field, button, errorLabel])
        stack.axis = .vertical
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor, constant: -12),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            field.heightAnchor.constraint(equalToConstant: 48),
            button.heightAnchor.constraint(equalToConstant: 48),
        ])
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        openTapped()
        return true
    }

    @objc private func openTapped() {
        guard let url = FieldAddress.normalize(field.text ?? "") else {
            errorLabel.text = "주소를 다시 확인해 주세요."
            return
        }
        errorLabel.text = nil
        onOpen?(url)
    }
}
