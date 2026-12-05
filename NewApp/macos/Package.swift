// swift-tools-version:5.9
import PackageDescription

// 说明：Web 资源（web/ shared/）由 build-mac.sh 复制到 .app/Contents/Resources/，
// 运行时通过 Bundle.main 加载。这里只声明源码 target。
let package = Package(
    name: "VipVideo",
    platforms: [.macOS(.v11)],
    targets: [
        .executableTarget(
            name: "VipVideo",
            path: "VipVideo",
            exclude: ["Info.plist"]
        )
    ]
)
