// swift-tools-version: 5.9

import PackageDescription

let package = Package(
    name: "OpenBudget",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "OpenBudgetCore", targets: ["OpenBudgetCore"]),
        .executable(name: "OpenBudgetPreview", targets: ["OpenBudgetPreview"]),
    ],
    targets: [
        .target(name: "OpenBudgetCore"),
        .executableTarget(name: "OpenBudgetPreview", dependencies: ["OpenBudgetCore"], path: "App"),
        .testTarget(name: "OpenBudgetCoreTests", dependencies: ["OpenBudgetCore"]),
    ]
)
