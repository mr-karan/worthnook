// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "WorthnookKit",
    platforms: [.iOS(.v26), .macOS(.v15)],
    products: [.library(name: "WorthnookKit", targets: ["WorthnookKit"])],
    targets: [
        .target(name: "WorthnookKit"),
        .testTarget(name: "WorthnookKitTests", dependencies: ["WorthnookKit"], resources: [.copy("Fixtures")]),
    ]
)
