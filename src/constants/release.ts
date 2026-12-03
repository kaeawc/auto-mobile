/**
 * Release constants - DO NOT EDIT MANUALLY
 *
 * This file contains release-specific constants that are updated automatically.
 * The values below are defaults for local development.
 *
 * The checksum registry is an ordered array of validated release checksums,
 * newest first (max 100 entries). "latest" resolves to registry[0].
 * Pinned versions (e.g. "0.0.18") do an exact lookup by version.
 *
 * During CI/CD release builds, new entries are prepended to the registry via
 * scripts/generate-release-constants.sh
 *
 * RELEASE_CHECKSUM_REGISTRY is append-only and records TAGGED releases only.
 * The nightly checksum job must never mutate a tagged entry: nightly builds
 * from `main` (ahead of the last tag), yet a tagged entry's download URL points
 * at immutable, already-published assets — overwriting its checksums in place
 * makes "latest" download the tagged asset but verify it against a main-built
 * sha, which cannot match (see PR #3784, where a nightly runner sha landed on
 * the tagged 0.0.44 entry and broke fresh-install integrity verification).
 * Nightly instead overwrites the dedicated, mutable NIGHTLY_CHECKSUM_ENTRY
 * below, which is deliberately kept OUT of RELEASE_CHECKSUM_REGISTRY so the
 * resolvers ("latest", pinned lookups, resolveLatestVersion) and the release
 * integrity gate — all of which key off the registry's first entry — never see
 * it.
 */

import { ActionableError } from "../models/ActionableError";
import { ENV, readEnvBool, readEnvTrimmed } from "../config/env";

export const LATEST_RELEASE_VERSION = "latest";

/** Executable whose SHA-256 is recorded in a release entry. */
export type RunnerSha256Target = "runner" | "xctest";

export interface ReleaseChecksumEntry {
  version: string;
  apkSha256: string;
  ipaSha256: string;
  runnerSha256: string;
  /**
   * The executable represented by runnerSha256. Missing fields predate the
   * xctest migration and deliberately retain the legacy XCTRunner-stub target.
   */
  runnerSha256Target?: RunnerSha256Target;
  /**
   * SHA-256 of the persistent on-device H.264 encoder jar
   * (`automobile-video.jar`, #3776/#3830). Optional so registry entries that
   * predate the jar's release delivery tolerate an absent/empty value: an
   * absent checksum means the jar is unknown for that version and the client
   * degrades to `screenrecord` (see #3834). Populated by
   * scripts/generate-release-constants.sh (#3833) for releases that ship it.
   */
  videoJarSha256?: string;
  /**
   * SHA-256 of the signed, universal macOS ScreenCaptureKit helper archive.
   * Optional so releases predating the helper's GitHub-release delivery retain
   * their prior, explicit development-only fallback behavior.
   */
  screenCaptureHelperSha256?: string;
  /** SHA-256 of the signed, notarized universal macOS audio-loopback helper archive. */
  audioLoopbackHelperSha256?: string;
  /** SHA-256 of the tvOS simulator runner Build/Products archive. */
  tvosRunnerSha256?: string;
  /** SHA-256 of the watchOS simulator runner Build/Products archive (#18136). */
  watchosRunnerSha256?: string;
  /** SHA-256 of the visionOS simulator runner Build/Products archive (#18136). */
  visionosRunnerSha256?: string;
  /**
   * SHA-256 of the universal ad-hoc-signed iOS-simulator prototype-agent dylib
   * (`AutoMobilePrototypeAgent.dylib`, #10564/#10565). Optional: releases that
   * predate it degrade to "prototype agent unavailable for this build".
   */
  prototypeAgentSha256?: string;
  /**
   * SHA-256 of the universal ad-hoc-signed iOS-simulator prototype-viewer archive
   * (`AutoMobilePrototypeViewer.zip`, #12255). Optional: releases that
   * predate it degrade to "viewer unavailable".
   */
  prototypeViewerSha256?: string;
  /**
   * SHA-256 of the release-key-signed standalone ProtoViewer Android APK
   * (`automobile-protoviewer-<version>.apk`, #15301/#13623). Not the iOS
   * simulator template viewer (`prototypeViewerSha256`). Optional so releases
   * that predate it stay valid; filled by release automation
   * (scripts/generate-release-constants.sh), never by hand.
   */
  protoViewerApkSha256?: string;
  /**
   * SHA-256 of the signed, notarized universal macOS Network Filter app archive
   * (`automobile-network-filter-macos-universal.zip`, packed with
   * `ditto -c -k --keepParent` so the nested system extension keeps its
   * signature). Optional so releases predating its delivery stay valid; filled
   * by release automation (scripts/generate-release-constants.sh), never by hand.
   */
  networkFilterSha256?: string;
  /**
   * SHA-256 of the arm64-v8a `deviceCondition` memory-pressure payload
   * (`automobile-lmk-pressure-arm64-v8a`, built from `android/lmk-pressure/` with
   * the NDK, #16402). Optional so releases predating its delivery stay valid;
   * filled by release automation, never by hand.
   */
  lmkPressureArm64Sha256?: string;
  /** SHA-256 of the x86_64 memory-pressure payload (`automobile-lmk-pressure-x86_64`, #16402). */
  lmkPressureX8664Sha256?: string;
}

/**
 * Ordered checksum registry, newest first. Max 100 entries.
 * Each entry represents a validated release build.
 */
export const RELEASE_CHECKSUM_REGISTRY: ReleaseChecksumEntry[] = [
  {
    version: "0.0.97",
    apkSha256: "332b0856d6d1baf85434c4bef214af0fdad666bccfcca72b4b28326b569aaba8",
    ipaSha256: "be0a1f192ce97d86fc63a2bf4fa5e519fa74454bc20a4a2ce3ab94821c012dcf",
    protoViewerApkSha256: "0247fb96f9ae37fb06459b4591e2c48179d42446ec7726119f837a8cd0f8f637",
    runnerSha256: "275f102bf70bc48bc868b6445542b153f0726f03bb13c171b5c3e51d58f344d6",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "fe0c02e77508a3230677b2ceee473f3323e8eb5e3ac561310edbab6d8f13fc76",
    audioLoopbackHelperSha256: "51320ee9cc7744193ca7b29442bdf6bd4cbf8347f0be4e3e52d61ea74913ecc9",
    tvosRunnerSha256: "5a2b7fb3c2ead096afa229645fde0207a583667ef5192402c11052034b297a41",
    watchosRunnerSha256: "d99c6be24c360731213086329ad6b95183c7df4a93920ea4490ed1eb2ba57d41",
    visionosRunnerSha256: "509a594502713ae6053429ce2f7c9857a5cd01f98b5a5decde52ab9ec468f8a1",
    prototypeAgentSha256: "b1fc58cfc711096df077252e32830ce21a99c7ee079b1d6a74ce39e65713f6d1",
    prototypeViewerSha256: "ca2fd285d9e2df0d4d922cfbd79233fb94b444d29bb032bb71971cf9237701e7",
    networkFilterSha256: "8012d56c7f3c71f82db2e5fcd6105779c701af6591136dd78c423b6fa0f1417f",
    lmkPressureArm64Sha256: "0de62ea4977e1b1be2f7fe2b646319c7988a7df89398a56caa90a0febb7a681c",
    lmkPressureX8664Sha256: "37a5194393e58b4e715382ff1a81d7e47ad4311307c8a2ea4e6ed76f9f1210fa",
  },
  {
    version: "0.0.96",
    apkSha256: "00448b1f87864d591d18316cf038ba860289bacc40d9b96bf7c4d1d0d1d7fc2b",
    ipaSha256: "261e4331ce64b33c75f818fcf320afdda8baed7bcb18933303b364a2e70c27c3",
    protoViewerApkSha256: "34753fd7eb0e6f1ada42febd7d140df3e1a4cf4b5026f1a93f975df5ed50246b",
    runnerSha256: "a96d9d303d299d803b9e0ce4bdbd59c3e4a6c660054e73410f34d865073e9691",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "d1e05ed66bb3626f95e00c5fa7b9e1e45d92271bc49edbfa77dccf71fd661a15",
    audioLoopbackHelperSha256: "241f8b42ec68307ee303328088842d75c667c59cf1a0de8eb1a91a8410b42e95",
    tvosRunnerSha256: "311f0ce34f898de50ed11b420c1add44685d5a7feee6630f0727f2b62f063691",
    watchosRunnerSha256: "d6cfd092c1ffaf03db1c5c9ca680b5287ac708caead5db994c9d824adcd78f96",
    visionosRunnerSha256: "6db4d898702f8ff1a74e3b817144480ee7a912c5c955635f5fa59e148acddfc3",
    prototypeAgentSha256: "9196a5848664d5e41e8323d9d213f99548b71848d7725c6c91e7d0efb2c9d4a4",
    prototypeViewerSha256: "c92984280d22ce038840e8bba6476f8544d3a31396270d985937910e5bcd40c5",
    networkFilterSha256: "67ef896496c26019e4c978d9709815c8f97472cd35ebef4adb26b7a7084b08eb",
    lmkPressureArm64Sha256: "0de62ea4977e1b1be2f7fe2b646319c7988a7df89398a56caa90a0febb7a681c",
    lmkPressureX8664Sha256: "37a5194393e58b4e715382ff1a81d7e47ad4311307c8a2ea4e6ed76f9f1210fa",
  },
  {
    version: "0.0.95",
    apkSha256: "c06ad6fa82a5a32fcd31efcb5b5dbe711488efd33350286151575b5fdfbb2dbf",
    ipaSha256: "203fe633516b88c2d52144ad4de04e4e14e961e30e162b26e8d8b9f465b33a34",
    protoViewerApkSha256: "46363f402fb023a15aa760fa000a36bdf9d2069d4d53822098acf350207bdeef",
    runnerSha256: "1a880fa06ef75bc191f0cfe687cfe312380a246e72c34afc60b28faae2e4f0f1",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "aeea9ec506995d4cf640a4482b1bc17f33746228df6764dfac882024594ab7f1",
    audioLoopbackHelperSha256: "044d96bc83223e60206edebd8da3b4b0b18a005afec504caffaf3714349303d8",
    tvosRunnerSha256: "c9ddd72fa89c255010a26f2516495a46f741a2a147ab467c896c5f5798f58c04",
    watchosRunnerSha256: "155579d8fa268a2b3a7a814bc6bffefc3882c944ca04aaceb26dbba0a396aeb6",
    visionosRunnerSha256: "9dea15b3199a997d6c44a8941d53aec2a74e195ac5634036735cf6e916089a80",
    prototypeAgentSha256: "4a51d433e5762cae012de66085acbb8ef09f1b69fd59114ad5d859b9bb5f7616",
    prototypeViewerSha256: "1740ceefdeccd0f0067f85f452f3cc2ed185c6ae6969e60e70f7dc4dad1dbc78",
    networkFilterSha256: "8bb259b8f5bda2748244c82a28cbe8a30e32df77c1f9a24c3966bf32978b78ee",
    lmkPressureArm64Sha256: "0de62ea4977e1b1be2f7fe2b646319c7988a7df89398a56caa90a0febb7a681c",
    lmkPressureX8664Sha256: "37a5194393e58b4e715382ff1a81d7e47ad4311307c8a2ea4e6ed76f9f1210fa",
  },
  {
    version: "0.0.94",
    apkSha256: "22882032b1443c2e24225d9cf99b67067f04a2cd7a659b7c30faa612c19540ae",
    ipaSha256: "a5acd6b54760c112865a950dc6d8ddaf804ece2bff203931b17a2942d01fece7",
    protoViewerApkSha256: "d4aec756c1503009ddd0593d35a8929019ffa496061cea1665551eb08ea4d78a",
    runnerSha256: "7f9fd313b1cfc0d2ae53a3574209aab020ed19993fd1dceef97b215d1d477978",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "a7f812acf7b4ec5ccb62799caa6a25d2841f750da6245e3f6f7ee9684a3112d3",
    audioLoopbackHelperSha256: "8396938399b7cc8dbf6395ade96b8193721b76d42764b0049013e086558da683",
    tvosRunnerSha256: "576554e0feb4c6a1907e40f690b59ed931a9b9b154e9d256185ee23e3e9e761a",
    prototypeAgentSha256: "ab10c08e45560e355be1765f7336b1d567a1ce8f10b0afc0d802a4c4c7b4a585",
    prototypeViewerSha256: "b1fc93da0ae4122ba267dd97054b3d75c0560a67cd21cb7664a3fb8c95f1af27",
    networkFilterSha256: "d0161acdd9c442d8377198c4200614f869ba064452334add2130f3ffa2873349",
    lmkPressureArm64Sha256: "0de62ea4977e1b1be2f7fe2b646319c7988a7df89398a56caa90a0febb7a681c",
    lmkPressureX8664Sha256: "37a5194393e58b4e715382ff1a81d7e47ad4311307c8a2ea4e6ed76f9f1210fa",
  },
  {
    version: "0.0.93",
    apkSha256: "abef6771c805df7b7870b953a1a687fbff4fc104d8aa63f170cdf1e5fa9eb1d3",
    ipaSha256: "2cfb496943fd9243b2076f186653b1bfc41db19b9752a56fa8d905344ea05651",
    protoViewerApkSha256: "94bc38a8dc91c8c0e538f3cf730caf39be26493c7515c83fa123c17c03f0e774",
    runnerSha256: "560b9d76e2085c088ad6402c27abae02758be1feb850dab6d3f66f2ed7840451",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "b85ad35a20896e0f2076ca1878df4714c5ecac152b0a59e2c9a85180eadf9850",
    audioLoopbackHelperSha256: "1dc1dc3ff15f23a31228146758ae35ef9513ee738b863d1072c9e1920d1dce92",
    tvosRunnerSha256: "19c16d9c003d823806a7574742d9b9d82993535f2a5f92831e9527acc760c34c",
    prototypeAgentSha256: "cb74012b177f896363569dab40d55fb760f109ddc83c785919443b545b298359",
    prototypeViewerSha256: "6d1328431d869981600bf71b0f53390a06b5dec46de4d6d89784263786015e64",
    networkFilterSha256: "9fdecddb2ec6b61f938c6aebde4d11c966b283d0dcbdeed02f73b5fad3ef6db9",
    lmkPressureArm64Sha256: "0de62ea4977e1b1be2f7fe2b646319c7988a7df89398a56caa90a0febb7a681c",
    lmkPressureX8664Sha256: "37a5194393e58b4e715382ff1a81d7e47ad4311307c8a2ea4e6ed76f9f1210fa",
  },
  {
    version: "0.0.92",
    apkSha256: "dc53aff0d1859dfa6ce0c664e43c37ae80c49915dbe7fcc45dc4e2a7a015f863",
    ipaSha256: "4cb0a3dcfb87bddb4f5c8d7fc2ce2c2a48dc26a11107f420db02aa10c0e84de0",
    protoViewerApkSha256: "c4263f5562d57eca70494848740228590bb744ad35ed7580b81172d1cb2aba18",
    runnerSha256: "786e5c8f9add807ac4fd0a12078ce4c5afb47b65b2acf3993fcd32d51dafc032",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "c3bf53fd1dc363ed4ecdc1bc493217af81a976b5185ee16eb50e5ab6e1dc6a34",
    audioLoopbackHelperSha256: "c67731e6c3e5c0f1587db09965e16a6bc2562240bbc123123abddfea3814c36c",
    tvosRunnerSha256: "4689dc1d1d5befec48fb023c1d3d6ba47784c1fd5f25b6cc34d5eb56a598d783",
    prototypeAgentSha256: "cb235e9641245d26e8095d7ac256851fb92349f30b51dc190e2e46330296da2e",
    prototypeViewerSha256: "549c64d1fcda565bf9a4adb1599fa61df01981cea528b83911aae442ec3d7119",
    networkFilterSha256: "ef11d70d6f3c954f30e67965b8fc1857039ba5da25aa60c57904f07346123990",
    lmkPressureArm64Sha256: "0de62ea4977e1b1be2f7fe2b646319c7988a7df89398a56caa90a0febb7a681c",
    lmkPressureX8664Sha256: "37a5194393e58b4e715382ff1a81d7e47ad4311307c8a2ea4e6ed76f9f1210fa",
  },
  {
    version: "0.0.91",
    apkSha256: "a7dff5a6fbef0b931e1be15e83e422f39df0cc6cc161c41f01f2328372076949",
    ipaSha256: "3eeb0b9c28b6e26095af6df2556b780538d43a9926c408aa5cb5142c1f7b6320",
    protoViewerApkSha256: "0481dcd6fb133702dba7c6e64502563d32db667ce78e0245b258dda2918a5942",
    runnerSha256: "16877723621f2861760db60d02ad1e26e926ae9544ba1b65c53d44265a7b2493",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "f19aadbee08fba88bbf78fd528d40bbc31f985e5abbcc95cf09284f9c34dd00a",
    audioLoopbackHelperSha256: "933c9cadb55367a1e93ee1c4346735a2bd9b44add726d3ce47a11c92d640df1d",
    tvosRunnerSha256: "2ac29c44ad7c4596fe33795cbfbedf807d85fb87e5e0c75b279554f2637dfbb4",
    prototypeAgentSha256: "c5ece2558a9de845de41410c19fd1de54b9f6e9dbdd1e95e27ebdc5f48c2f647",
    prototypeViewerSha256: "a17524efdb8c05837e681e3c4c450804a7be6b3a580d3f9f354f8a669db04473",
    networkFilterSha256: "80f8cdd4842dbb3475ace273ddd0f76545cceb4723d5f74faa28dc1ac4c98572",
    lmkPressureArm64Sha256: "0de62ea4977e1b1be2f7fe2b646319c7988a7df89398a56caa90a0febb7a681c",
    lmkPressureX8664Sha256: "37a5194393e58b4e715382ff1a81d7e47ad4311307c8a2ea4e6ed76f9f1210fa",
  },
  {
    version: "0.0.90",
    apkSha256: "032cc4970687965b83bb03326670cdef29a6464d9c42ba4174017bd032127e95",
    ipaSha256: "b9e0e0c40565698d9b6235fe6f2b384361f19e5084c0c5f5b06bd1b3155e7355",
    protoViewerApkSha256: "b170d0aed782d4848695a33f237047f7dc63410c287b5492360d1d997d33134c",
    runnerSha256: "4d505b343150b1da2421770a033ad2526e64239970b55cb50b99d4dae00bc6c8",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "cd41ee407a685da9ece4f9daa34b9b2cbac4f7a27051cfc91d9c505b0d4be67f",
    audioLoopbackHelperSha256: "b4ac9632e5666a360dc484a600778198b0109bf09bd603ef78ff287796c6d845",
    // Pinned after the first release dry-run produces the archive.
    tvosRunnerSha256: "",
    prototypeAgentSha256: "6abb179f012d43471011f9fbb9f811ad669364df16fac5b5f27f475771938cf9",
    prototypeViewerSha256: "45aec520f9e5f72b93a38dab31a88cc30384c20e94a803c5b00db2d3577a7dda",
    networkFilterSha256: "d9ef285c5ec950aa1c85402bc58a2bf326d9a45481f9b78a150515564e9eb4f4",
    lmkPressureArm64Sha256: "0de62ea4977e1b1be2f7fe2b646319c7988a7df89398a56caa90a0febb7a681c",
    lmkPressureX8664Sha256: "37a5194393e58b4e715382ff1a81d7e47ad4311307c8a2ea4e6ed76f9f1210fa",
  },
  {
    version: "0.0.89",
    apkSha256: "b36316762569410a88e9dad7b23ee037e8379b9f9ecaabddd912db1f68646e06",
    ipaSha256: "d3ca14a76f26f8021de74e0ef3a4417e18d36d61a181ca7779c35250dd15b4b1",
    protoViewerApkSha256: "ff3ea2c155951c5a64caeb637e4ddd0ad38e7e5c375bdf35a25fd1487b051d5e",
    runnerSha256: "885d7a96cd2d1ffe7f8db01e18d3ead4a3a9a887e51b5d78aded226aa9680ccb",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "9c274523a1ab2a72d15e69d01a34ca6409f5d16d1097f0372463f535ccb9dc37",
    prototypeAgentSha256: "93d8d3ff9e3e5c78b24dbb90bcf069bb6b68390de09e7372da6b6cb927a43713",
    prototypeViewerSha256: "4b98dee48a8950e2b8626a42509b177e94472aae70a50348f4a231956e243306",
    networkFilterSha256: "e0d4cbddf645aa7f225019927ff59ca040ae9e90a22e0cb772a5d9753ee675f3",
    lmkPressureArm64Sha256: "0de62ea4977e1b1be2f7fe2b646319c7988a7df89398a56caa90a0febb7a681c",
    lmkPressureX8664Sha256: "37a5194393e58b4e715382ff1a81d7e47ad4311307c8a2ea4e6ed76f9f1210fa",
  },
  {
    version: "0.0.88",
    apkSha256: "de6b78a022dcb62ff862b137076ac7202866a9896bda6d04be20dd7ab1ae377d",
    ipaSha256: "4fddc878276c9ea0a86008ea45422a41c31885cec70d5060b1ad573d45e8b893",
    runnerSha256: "5e6cf51eabcd6e7a7cd49e5205208845d11a54ae126fa235bee261120e7b0dc2",
    runnerSha256Target: "xctest",
    videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
    screenCaptureHelperSha256: "bb0696c32e2ef61ebfede73a844817660e6a5aebbc8258dcc03e487afa294fb4",
    // Pinned after the first release dry-run produces the notarized archive.
    audioLoopbackHelperSha256: "",
    prototypeAgentSha256: "cc644a6dc81fd4aab561e2b7e8c1ba80a320a5b68da1729b650e750fd1b726e2",
    prototypeViewerSha256: "3fdabb1600c84db71ec8dbd089d8e741c1260bbf7631c48b5505b017713c7d22",
    networkFilterSha256: "ab1455dc7d737d4fc003ffaf11b5d2033c8b70f8648e059d7beef6164ce76336",
  },
  {
    version: "0.0.87",
    apkSha256: "65e6c420b48b9af28377df9b68073b6151567a90059cefb33e677a5310cb6544",
    ipaSha256: "0d5bc367976e67475400fd85a84b85c2e51bd4efa31060bfb43fbba47c4fab7c",
    runnerSha256: "1063cab4de18f363b8a7d1177d7df89687bcb19b85f0b93b504f509a12d6053e",
    runnerSha256Target: "xctest",
    videoJarSha256: "943adc314a3a573108619cba3326b2a07ae42c9d631b15bb284e480115e639ab",
    screenCaptureHelperSha256: "02034a9b3973240097b853c4281b0debbd979195ab256c825f2d1a207a86e64b",
    prototypeAgentSha256: "9f329aea7173a371c180364849d5823fd12f96c0b5716953b68e255de1fb5b41",
    prototypeViewerSha256: "60ac1b236434ac112aa293efcce258123db2a6f341bc6f809438f0b375b97fd9",
    networkFilterSha256: "b177bccc11732773f7df2bfc0c398924739a92eca2fef2a5e822a3098561511f",
  },
  {
    version: "0.0.86",
    apkSha256: "49ce5a2cc5cbc6f1cf5d05652793707d17ac795383f054296f9fe2777309300d",
    ipaSha256: "95e1619c2b9c2de8125f30ac741bc584d82452ad07636a0aba0204cbb9e6502f",
    runnerSha256: "70160935df86b56665036ffa62265249b3acf2feee992984793abfe99e8e56d4",
    runnerSha256Target: "xctest",
    videoJarSha256: "943adc314a3a573108619cba3326b2a07ae42c9d631b15bb284e480115e639ab",
    screenCaptureHelperSha256: "369d76f31b01eb9a4b3423749680e9e29b625a7437f18eb3b41a9c23a3321aa5",
    prototypeAgentSha256: "a7566c028ddc75d621096ebee255a9d040c75f638d65d542376578e109e5cd21",
    prototypeViewerSha256: "7d96eb2096c9783d98693aafa54d6b956d89a66bfbd8b34bee7c7742946cd5c6",
    networkFilterSha256: "d711d57ddd831477c9f08164954b7605e7f77027959e24eca282f95e396401ac",
  },
  {
    version: "0.0.85",
    apkSha256: "0e27ecf86d6c9c034d35fcb4bcc1f0235ad7aa49c5bce59459a979d7efa57c20",
    ipaSha256: "70b14816e153e190ebf13461510382f0ef08852caa3f2d75451a49ac00f9e0ca",
    runnerSha256: "ff0ed610f1616d0e83e79355b75cec3f04ad5193788bae9c8a7697e8f2b5f549",
    runnerSha256Target: "xctest",
    videoJarSha256: "77c3a86153ce9cc906f96da73d617d21d4bad1081270157cfbe80a6c83ea5e59",
    screenCaptureHelperSha256: "b0d7a7eb1c319a46cca5b49279ae90556af40acdc3e8c2e860d9e9f857bcf1b6",
    prototypeAgentSha256: "d729d1511995c36b2f9fbbfbb2a081fc2a5ab910c063c390d5b1b8082bbf64a9",
    prototypeViewerSha256: "928a2eed6311fbbd1173497f1f936a4ba2381ceb42aceddc1b302f9286a6cb75",
    networkFilterSha256: "cd065f488ba7c6d708fc0d3246e77f00f7340736ecff510ae1fcbd7e580f38d4",
  },
  {
    version: "0.0.84",
    apkSha256: "9e551d6d686c3e25100346302aaad3383fa185ede00c102a221c3183830f4651",
    ipaSha256: "2d047a55cbe7f178b2f0554856e54d1d18264c46c19d4d81651774ae3536b4dc",
    runnerSha256: "b5dcf58c9899f422060edcc32471249b022a19754f26c1955c6823ace391dbef",
    runnerSha256Target: "xctest",
    videoJarSha256: "ff288b15e0720a02a831a8c166f5c63e580e1242c641a62ed8b03973fd6ebe11",
    screenCaptureHelperSha256: "c6987679e04d612c1c1c14d706291979e64ef48039f0a47be91eef911774e8d4",
    prototypeAgentSha256: "d9602fb3a39ecd4c4873afe4592850c310fae831be39103e66267dd606d8f381",
    networkFilterSha256: "1c31070cd3ce59a50964357058b839e80f2987426726a9ea8e10b03123d9033c",
  },
  {
    version: "0.0.83",
    apkSha256: "2bda94a9e3124b261da4ac48f155c3e4d0aa2c0ec7ac72f50e2c1b74d80eb663",
    ipaSha256: "b189ab90bb1f086732b6da339e4b0faa85e0aa20631684196be15bd74967b11a",
    runnerSha256: "7f8f6206c12a8c049d39e510f3c4158f51104a2dfc9212f37d90b25b67b2d676",
    runnerSha256Target: "xctest",
    videoJarSha256: "ff288b15e0720a02a831a8c166f5c63e580e1242c641a62ed8b03973fd6ebe11",
    screenCaptureHelperSha256: "a3a0692b12cf1aa1c10ce62abbe494a9c8495c4f2d261713bfa54a1c459e95e0",
  },
  {
    version: "0.0.82",
    apkSha256: "7298cfb5aefb0df147498642964859ccc53e3816a36b48fbcc689d238339253a",
    ipaSha256: "e16545b7bde96d174e5c7dc6ce20c6563710ff2ee1915ed7b853f10911bc0e1c",
    runnerSha256: "7f2aeba5526f1fcde27ec89a1296c41f09b77042ecc8df30f34c562fabd13d39",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "f52e756c3ac74f56614d9268e7e181391db37a8dd2c500d5aa44707729015de7",
  },
  {
    version: "0.0.81",
    apkSha256: "229d88e79e1cd49a13a333facc0094f6cc86ae42e0012510674d64790d07f464",
    ipaSha256: "d212b907ae6c2b61f78a656c01d5fc81c86b198f2e4d93b65fb6dd7155b60ddb",
    runnerSha256: "128ceb368ffad8c6e659fa813cdf7db644e19d4ef75f6bc8ec5ca31b4b93fb1d",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "8a9fd37ea1aa65ac503749678550c2d2ad2bd9f64695c03a822a463a3cd749c6",
  },
  {
    version: "0.0.80",
    apkSha256: "867aab935373cdb5ab7ee4ac422eab85c1dd404ab0dc027cf29146589d974a45",
    ipaSha256: "4ca6098eec92da0fd4f6cf4d5a97d6bcdb66195a455488ddc8df0a4011c31031",
    runnerSha256: "ae2f1c5aa3db6ff645800f9aa6c15bb22921c827120ee05ad9c3577ec4febfdf",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "a175ba047df328f0850d7935381f2a4f4bcdde7549e316bf6fdd6da48a706499",
  },
  {
    version: "0.0.79",
    apkSha256: "734c22d3b190459f9a16a4ff07e49f7114c4732a6f6e17955f1ebbedadd1b25d",
    ipaSha256: "5005eb0ea29e27cc3d14f46f8e8fc8d690c3e31a4d27c9355baad7e2bd4f0f69",
    runnerSha256: "8cf84ff3f09b41a36214756ebd390e6569be6a53927be8428fd1ff8f1516d663",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "60ca09ae58f309dae4a736d6a162709b3c0cd1d2e99eee8ba2b48f78e09dfd03",
  },
  {
    version: "0.0.78",
    apkSha256: "163758a739e6f8cc32098aa742790474a535d68debbe2a311b4514f07545f01c",
    ipaSha256: "b7304d9c702927247a2b5a6b9ef7ba3b236ebdbad6e091c4feb41fc27ab9ca4a",
    runnerSha256: "6d4b3c6a1b78c37544e5a8a463bd217007939aeefbcfe732d6051b5c30c08e06",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "52982db3f556aec030cf2230a71dec787ca5992a01dde01898c2038da986bee2",
  },
  {
    version: "0.0.77",
    apkSha256: "973370ac486c2f1932021c9d4970235f2b51fd71515657edaa82acf7754df196",
    ipaSha256: "fb3769111f469915ea922e09872070ec6e5d484a079f9b42229a83ddebebe08c",
    runnerSha256: "6d9cee8c8bf9f1f51d9bc464701abd6dcdc9ec79b84243d07e9dce7fbb3a9658",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "7eb061e4e6358259b7185d25c6ef0f4bea7f625c3951ead52c17ce6c5c0eb236",
  },
  {
    version: "0.0.76",
    apkSha256: "5543e7025092524aa9c475684a4b45aebf79a43a7981f0ffb10a17765fba3188",
    ipaSha256: "4c9004b8dd01fcd7bfc23a80023df36c196ed116f6d2f56c09f664c5efa8ee18",
    runnerSha256: "02f02dcc8facbe5f938ff9e6d2996931783ab9425a7ffe7652f6b3ae26d6df0d",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "fcd790a04095e2cca011d032d99abc7c9c1ad3d2a05967936b121344e097f4e3",
  },
  {
    version: "0.0.75",
    apkSha256: "2680c3ffc4c10f6ab5de165f9a025e710903fc09da628bf83bf3cf75358589ee",
    ipaSha256: "8881bad6cc0cefb711d02a9f9b6c2bc82dcc01c3372f6c95bb52d492205f8af7",
    runnerSha256: "2147d1a71d3adbf331abe19c10152050e2064ce397b474c98b47c35e59f84424",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "6a4fd06634bb4bc518287d434c35d6c253ef3cd8bd645d03fdb1e35f4569680e",
  },
  {
    version: "0.0.74",
    apkSha256: "e4c2c5970dd32a71beb728775b2db2cf7a3d84cf464465fa285e2e1e95f413c9",
    ipaSha256: "74d72f79fcef19d12a168c3bcba0ee97c8ab19ab22deb9975c456b1773745b74",
    runnerSha256: "ecc14635bb71f616826e3fdf48cd08696f50dd0241c5dd5d0ef1d12505f3bd28",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "bdd2ef9f7ca636d2e71698fd4cdfa996e7fca55b977ec488c1a937506eecf5d2",
  },
  {
    version: "0.0.73",
    apkSha256: "d75131040b17b60514eb2a35b707590507c28bae818c11a5324831b38eb06902",
    ipaSha256: "0b2d851112ca77d77664d4f963677bf2c63d71910044497291516fbe39e4f655",
    runnerSha256: "d6f9aedd49a91b9daff3dd554ae855100425d8819d64cb08257a88a602ff7015",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "ffdfb0d6cf920c39b405d4688404efa3ff4d55f280b79b0131d5c98bc8a06d41",
  },
  {
    version: "0.0.72",
    apkSha256: "3fa14a3e6d424cb338b490a08cbff91b6743a19f79777160496ed2608d03481c",
    ipaSha256: "66c9d2863d2e5ae6d868e7c44ef8208de1d408c94859caedb8d8526d5da9566c",
    runnerSha256: "e8d5633ce3a4b39eb31d1d0ebb5a7dac9132e996026ffa21c6bffb104fc3562a",
    runnerSha256Target: "xctest",
    videoJarSha256: "345887c28a2e0272d09c9e85ab1f571f1d05b68b24bc2c9f082b3e4518cc777e",
    screenCaptureHelperSha256: "c1f2bb60f2b05cbd54c05cc2de94b67991a9122ffe51d6c6ac98a611d667b635",
  },
  {
    version: "0.0.71",
    apkSha256: "81498270b95f0d78c5621030960883d14017a88135fd2839fc59e8f5aa4a0224",
    ipaSha256: "85d02e85dcc0309538aa1c094125c199c99e1668c5da2abc0269355c08392e28",
    runnerSha256: "31bc5bf31ffbf500aa49b55f2d61a380c48d9f2bace2a4b400c9851d3ea0642e",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "525bc83a1ec275884fe7b281d231ab7f01003bd93247b05538c0c0d9bdddce4b",
  },
  {
    version: "0.0.70",
    apkSha256: "a0d8bba12fce1395fd32bfdd5567b7680f9ce220a430766cc1444abc79e9914e",
    ipaSha256: "f57db6f95333dbb9b932b2d2b8d9f08729946fe87910c35848496155531d87c4",
    runnerSha256: "3e873bb3bfc4755b8d8116569949d58b59e88b0de6d9c6c949519b953e6f474c",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "885e369bde6afc8f8d1a1183654aafe868a1fcaa7c7fa688688b4d42c20ce21c",
  },
  {
    version: "0.0.69",
    apkSha256: "c413aa51c2fb30fea7539873740c2b08e1a2f703752eb03e8f7ad58da6c473b1",
    ipaSha256: "28256f7c82b97cd30823e25caa49b00ce82c7047bb1c4e5cd63228aa80f2e37c",
    runnerSha256: "31d59101419a1a9a63f3965bc4825666208a2221781d122bcbe1d13a985b42aa",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "730bba741536173fecfaf2ccbb00768e9b2be3be38adc524132973c76562a882",
  },
  {
    version: "0.0.68",
    apkSha256: "95ed259c766d477d788a5bdf1ff851b6fe2198697f8ae2fcaaf690f0cb708fb5",
    ipaSha256: "a302bf4702c97fbf0d7dcecf22de4f470fd99602ee1f66d6beff5731a4a69aeb",
    runnerSha256: "a7735b690e0e090a50ee9023596abbb220b107736188fcf94a50bbe4ba884e28",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "6e87c7d36bfd27b3a832847402283286b31ab5e989cc7aab68ff1b5cdc979cc3",
  },
  {
    version: "0.0.67",
    apkSha256: "097eba00b91ad5bb435f15423c7b1efc181801fa8fb0ba690248dab41acdce76",
    ipaSha256: "f585a8dd1486d4585276b210fcdd972d436d9be1dba13e76d33131bccb5114ba",
    runnerSha256: "ab468b30f23a77d22297c149d3084aef3bbef4efef6f99fa2403bbccbca4d122",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "2639b1000180de2bda9f1c5d77e548fac5b529c1a50a0b4a338c18a85ceb7961",
  },
  {
    version: "0.0.66",
    apkSha256: "98f52fc04c429d14b1989a0adb219789e1f9590c799f04f865b10e4d0adbbfec",
    ipaSha256: "e6240589933833601be86dfda583fe85c8fa5ed2fe4516f5cc149cdf05a6796d",
    runnerSha256: "d072fb03ef1432b4a01760dd3d9f890458d86b1a4c118b26896f057a28075d1e",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "b6699df156c6cece51d1298c5ab14a6516bbe83645fda77b56fa750bf761e691",
  },
  {
    version: "0.0.65",
    apkSha256: "f5bde3760548fdd6cd67c58eb07b0494660ade08d7a15653e2006b73937e54ac",
    ipaSha256: "0c0134daa6c89e33ef98a7f2922e865b98ac26b317543228e8c1a52896496e9c",
    runnerSha256: "79a1f6fd5e7288ecbf3942c87357542c8dd0d481a60b211d9d65ea0051323e00",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "90b60c38c9f8353b77142631cb3e9dcfb730319e12bc88d6855c3e5a4bf715b9",
  },
  {
    version: "0.0.64",
    apkSha256: "bd824ecaa2ee8c3ce01dd4241925bb0c8ba680d3c1b75f6a0762cfe43e9f172f",
    ipaSha256: "3847654289a03a0cdccb755613ff8f88a5b61a53144b47800ddaea3c6631dfa8",
    runnerSha256: "d74d10b4f630729087e040969e37a2b4d16bf05ea478b64148c6250eb27aede8",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "6c5162b468a310c05a9b2877284996e73dac11c138fb485e3e2142971ee9241e",
  },
  {
    version: "0.0.63",
    apkSha256: "32c41a2ab7b6f1bb2f736f991de5010658ba5c7b1a1f5c990e390ed939454486",
    ipaSha256: "6f4a27c4d51b7cc8bf0b512fd163e0a1ff17cf4224c402c264788b23de78b622",
    runnerSha256: "e392dd7ff4d263c157b8958010447825eba53ef3aa73a54222a5a7090fb41db9",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "3a011807006e8c41ea5cb1ac2bb3e272950dc73f3dacd100e8a054411866d3d7",
  },
  {
    version: "0.0.62",
    apkSha256: "cb7e7f2d98de39a6db3764633190fadad0eff996f5145f1f744ca1be6d155120",
    ipaSha256: "3129f6969effaa8532890eb9fbfe2abd3d09a93c7dfbd0144d59b520125ec0c2",
    runnerSha256: "1620b28469c8df6faa8c51e9bea068c96199eed0d502c8f15aac065cabf709d3",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "e613b4c0b41755ccb82a5df79bc5590dd3209f795172974a53398f89a8abbcf4",
  },
  {
    version: "0.0.61",
    apkSha256: "78daf484347778d1c05c75616ba958532db72a6332c97faf4764d2980ba5ead0",
    ipaSha256: "24ab62d5c6743ec28f7cae06f81ffa6315d98fc35c00b826d53d300e69ca2269",
    runnerSha256: "fc178b53fd4362fdb70110ee374851dc986240e7498b7bc116136db63629119b",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "ea8ab5be598f6eac1ae04704a7fcd541b9ab741122da35d639294c2c8b2f4a4e",
  },
  {
    version: "0.0.60",
    apkSha256: "0ec30d1edf43f584df81341e59e96edfff3f8530979b4900fbf90ac54d2500ee",
    ipaSha256: "a5e8e081ea4c921b486dddac6437963c758de5bc409ed8745b336c737c9cf26c",
    runnerSha256: "492a6bb051614c04213136b41bf10cacb2b762e46a7d790f021a9e3d7f60414a",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "ec4971263a1da4055f86eea3ab4ba476a8dbce3120ed74fee7fd7e983713b3f3",
  },
  {
    version: "0.0.59",
    apkSha256: "da01b3a770638cb94c230fa2b208ee1d92b1a2bd0d9c70032482c8e4a0d9b39e",
    ipaSha256: "83aa5438aae053dc2cbd0fd360947c17e8a1a20b6262bf79d94a68d5d6b64d21",
    runnerSha256: "f2fe389faa321472a7f295b6078b2b09599f35c08535e0cb092c405b730d2f3d",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "490aa92e3e1ebe299c9558141f0aada5a468beb77d3ef70551b5e69cf5f7c076",
  },
  {
    version: "0.0.58",
    apkSha256: "fcace1ddf3bde22b780190f4fad5ecc4e8e85321881eece1203805d0578eb5ca",
    ipaSha256: "09e53b39283117782c0db99c57bf36163d91582c47989fd784e981b114069ad3",
    runnerSha256: "e4c016a662246c72455b0231714f26a9b283086ef571a7d912dc7c8ffff6a2ec",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "01f97581849f1cf3a0a258e4cd71434f7798b5dc11dab99ff760be757c765f6d",
  },
  {
    version: "0.0.57",
    apkSha256: "97595fe23177ce5c8e44b7a50a1061ea5804797764fee0062dd5553720e4894c",
    ipaSha256: "13c3b995c2ac6f32cbc9f7f56fe97335025d570a5b9a968aa14b5ccf8e1d129f",
    runnerSha256: "898af838e3c5e41576dc2cd98dd46d059fe690c7a3db27306bf6c4f62d493f17",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "bd230276077391a5e97a2034e950c03714f8798bab8c94f5ce7bdd56cd70b585",
  },
  {
    version: "0.0.56",
    apkSha256: "cf3d479a44637ec2b8c05888207b5e3a20fb7f67f0706ac65c2274beb61ab944",
    ipaSha256: "621c6cdeb6d9e88b04072f9daf7f955051129be16fddd1c3828620a47e4aaa37",
    runnerSha256: "31094d3e12b1678252bbc27170e3d2a4c38818cea6b3c10e6cfbadf1e6051761",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "41c42eb5896e09f33ca2d09ef712217ef59cbd5f7b4abc2df812e77fc463bed5",
  },
  {
    version: "0.0.55",
    apkSha256: "c12f8f5d47a252c3128d5f71bcae56fb586c6c34c573fc6d5f7a2d19e108c6c8",
    ipaSha256: "73560b76e2dcb707ff0a0724214deb77bdceedebfbffb7ebd02d5942a48661da",
    runnerSha256: "c56afd1de9fa4fc8bee260b8c73b8da61eefd931e42330c906982fb8796ac00f",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "7d97186fca4d74a223a027a563e96d7879248f17979ead5bdf68c927522a9c3b",
  },
  {
    version: "0.0.54",
    apkSha256: "75289f35aa378d5bf335c9f4479f94012ebd3c20987ea47cb8ab961de38712d2",
    ipaSha256: "2810e3752c7fe1d3bf018f4ed34679a8b9aca6d696e0f4699b1ba74d8e5c2c38",
    runnerSha256: "4a0541207649738137b1c9f249496bbb8f22e8fcea09a0bea22f419716a6123f",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "2e2f4ede42ebc510fb9997c36e0838ee67e09ca93e18d7dedf68a91635413753",
  },
  {
    version: "0.0.53",
    apkSha256: "90abd8d18acb664e4bca01f0ff3c6b62356bf38c422850c5e81cea02a99aba83",
    ipaSha256: "f59df4678c2d92b9c0572599e4babdffa3125343cf49f74a47b97635131ae003",
    runnerSha256: "be40cd445514b83a9d5fae54cbd1688fc5f20292d2f70f8016a473644d371b72",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "038046ef2f043729f9cf38f1bdc7d7bbe6070a919759105a5470df2c0fb14fb3",
  },
  {
    version: "0.0.52",
    apkSha256: "b733c267e42d4af3b24ba15ae7c94393cdf775018c3167deb13d06f33c6d5124",
    ipaSha256: "f8c9d00607dfc9c25bd7ee3de785f5a0f7e516ee90c6a7209ae5af9129063be5",
    runnerSha256: "7573432ea9c86c29acec30662ad7512cdb299150bc607350c7e3361882577f1c",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "f15e2bc4f4b2fece0daa85cb3fa3acbfcd08318cc420fc0637b469cd078d34b8",
  },
  {
    version: "0.0.51",
    apkSha256: "e9da610303113dd13094b3f885090b846f5b8705ac203b09deeb267801049255",
    ipaSha256: "db5606723087f7b973893d4adefcdeb6aadf1da0e2bcc435ce1fe8787bafb712",
    runnerSha256: "abba47298118068aaad3b8ea4502d685263b6e83cd2c30bb0518840cb8443202",
    runnerSha256Target: "xctest",
    videoJarSha256: "e5ce791aed17a1bf391db5737367a8ca2d7792b805f2fa4235e4ec7f8cee062c",
    screenCaptureHelperSha256: "a46ec61cdd2c3ab64e0f621f3498726578e52bee407d16cd90cde32ca8164798",
  },
  {
    version: "0.0.50",
    apkSha256: "8007f267d566144d805d29d22fb0e69790d34edcdbdd0d444bad6d80175943e2",
    ipaSha256: "838025a37b8a9f0d15b0b1ad06ff40e5a2b0b3e09eeca845f9a874d3bac4030d",
    runnerSha256: "5e53b1614986f90b875e5ada0a8c97f5343c22e70bdaeafd9a8389e5b6ef78ae",
    runnerSha256Target: "xctest",
    videoJarSha256: "254d1bad102a96b1e8e90ee9ff6ff991aa6d65f7a36a35c3887db91f369ea12e",
    screenCaptureHelperSha256: "965a49653d0c8bc8a88d45e1919ef0a62267d6774c50579411076dbe397bb89d",
  },
  {
    version: "0.0.49",
    apkSha256: "c1023110ebbd12c012880b08be6715d2389294fd24c4a147a40d1d342ec473da",
    ipaSha256: "dbeacd346a39976414432964de1250a3f356baf783cd3a83d916f0117e772d5b",
    runnerSha256: "fc033a529c67d373c6eca965ec063343b6164628d62e14eca220385810427ae6",
    runnerSha256Target: "xctest",
    videoJarSha256: "254d1bad102a96b1e8e90ee9ff6ff991aa6d65f7a36a35c3887db91f369ea12e",
    screenCaptureHelperSha256: "67079809a52e3cad50a38f04e4e25d795c0756b35352b377ba9609bebb62ab0f",
  },
  {
    version: "0.0.48",
    apkSha256: "059162e622fbe25bce40b32658c9749318a909eb8b48398648c77a84cf3c25aa",
    ipaSha256: "86558163f69a0bf36e69546dbf685d16d8f3bf05385f1f7795a164e3a5fddf96",
    runnerSha256: "ff000ff053a57a1dac1d552463e474fdea5346acb08c96051695554e73428317",
    runnerSha256Target: "xctest",
    videoJarSha256: "1cada2f3bc86cacbed76efc8e46c1e110cb0b046036502b422d67cce0725cf4b",
    screenCaptureHelperSha256: "f284e9863cedb2e02de25f526114fd4017eece1ce1e19337210647c7b49d1898",
  },
  {
    version: "0.0.47",
    apkSha256: "aa50a056447337ca14c251795b064e792879a28d088fe484fe57893a020b9323",
    ipaSha256: "ef5d10dd97d78d8e372680fffbb511335781b03ffbf0c91e2692048da4c5f143",
    runnerSha256: "078375d34d3e8bfa0c3171e3f1a6558d0ca2c0ca1f0c5999cb49077934fbfc0a",
    runnerSha256Target: "xctest",
    videoJarSha256: "5e3760d04436af89ec909586bd244d79cd7acec9b84993f4302fa7bf480916cb",
    screenCaptureHelperSha256: "501e1253ded9fa2f331051b88013b47ca37343a1966fc106d4fcaa5e9bbe4c39",
  },
  {
    version: "0.0.46",
    apkSha256: "00771c13f372baff325c659e2b40050e72951fd8adfc395cff667850a2a9b376",
    ipaSha256: "ef353a4f14fa7615810de891595d118ff193d43fcc940f936f4d11ae311dd563",
    screenCaptureHelperSha256: "da7e138266156eedda9f8cb98bb7d5b63f29ad28746a1c144a16122a1639e2b2",
    runnerSha256: "b0eb970aad424d1c0dd84261c26d74b8c95570ba0f3866f18f1755586184c51a",
    runnerSha256Target: "xctest",
    videoJarSha256: "3f3135e22fffed1e088bd434545eec873a5aec48c7c038cd2ffecdeb6b642c06",
  },
  {
    version: "0.0.45",
    apkSha256: "68dbf04ba3c1871da0ed9ec540e1dbfec08610dd2afc1706d4a7fd94d1c3b5b1",
    ipaSha256: "8c678b2d7ae4b5c25400f8fd53cb5e1f12d730950e0eef4e608dfb8b50dcd773",
    runnerSha256: "bb5234ca32636506e5b8e02662381895eaedeefbcf007598e3ee9b9ac3c501b5",
    runnerSha256Target: "xctest",
    videoJarSha256: "bae314fbaa3f3101ab5f7ba5eddc9bd77bb927c54cb508d38ed04ca9544b9a51",
  },
  {
    version: "0.0.44",
    apkSha256: "e95f2b14e218bc51e92a44680cf38ceca9c9143014b2f74b803f47650614cf39",
    ipaSha256: "73dd4551ef7226d67a46423f6925775fc10d68198913b5b23bc1cbdceb50b663",
    runnerSha256: "b281f9fd516116164a76dc049a413d5123bfb7bf96c79c6ad654ba90c08ed982",
  },
  {
    version: "0.0.43",
    apkSha256: "7e4e2ce3c19b7473d171433186dbc7487df60ff6045dba66da7a320d31e63cd3",
    ipaSha256: "db0e3c4c172681068ae7ae24182f5569519b5fab034fbcf0e85abdc952b398dd",
    runnerSha256: "b281f9fd516116164a76dc049a413d5123bfb7bf96c79c6ad654ba90c08ed982",
  },
  {
    version: "0.0.42",
    apkSha256: "cb00a835f58ce2d0344483f27b7c35036bb6faa973aa3fcc66fe67e75428abb0",
    ipaSha256: "de55b77ee0e821b4f08b7cd1b84f9a2706f69279422901546e2dc6fdd4cc3f0f",
    runnerSha256: "b281f9fd516116164a76dc049a413d5123bfb7bf96c79c6ad654ba90c08ed982",
  },
  {
    version: "0.0.41",
    apkSha256: "ee1dff240e4dfc89b016197c80e929797485aa23292e061eee361b7404c772b4",
    ipaSha256: "01eaedef0cfcf38acd0a1fa8eebe08c3009e5db59320b23a045cd26506eb235c",
    runnerSha256: "b281f9fd516116164a76dc049a413d5123bfb7bf96c79c6ad654ba90c08ed982",
  },
  {
    version: "0.0.40",
    apkSha256: "8e89fbab6462ac1ead1f3f0a334aff4f5f299e7ae72e192045cf75e893ca87aa",
    ipaSha256: "38adaed641ac6a8590773682e127a80a86c54e5804d47394e1b0cd437009b9ff",
    runnerSha256: "b281f9fd516116164a76dc049a413d5123bfb7bf96c79c6ad654ba90c08ed982",
  },
  {
    version: "0.0.39",
    apkSha256: "eaad59dd85e17c4633098b772b9f761f2124ffb73a5ca7ede703a9b435046942",
    ipaSha256: "87a720544c83718e5b70c987aecf30d2e43bdb0f23163ac75ac225bb4aec0ae4",
    runnerSha256: "",
  },
  {
    version: "0.0.38",
    apkSha256: "0fb955a617654695036642662634d042c2e3d278b8e1dce20ccb37e425f059f3",
    ipaSha256: "f5a4a485ff8ebf3bfd0d73c8b7b10769177b419ccd62e48db188bb5122a2fcde",
    runnerSha256: "",
  },
  {
    version: "0.0.37",
    apkSha256: "f9b0cc92bf8f7416cdb0c458e16c7a41e4fdeefb80bb9429ab7c603388c99083",
    ipaSha256: "caccbfaa4da0015bab701a36b81ac87e3f3f3330cee77bb10ec8553724275f4f",
    runnerSha256: "",
  },
  {
    version: "0.0.36",
    apkSha256: "b5f56bb0ab065c60385a22013c97ee706213eb16deb5d4bcfa42f0a707b8620a",
    ipaSha256: "40e973dc8c87149e40a616658c74d90e648c6514cc642a5c3dd4a45a187e7600",
    runnerSha256: "",
  },
  {
    version: "0.0.35",
    apkSha256: "039b359bcf35f1ab6cc666005a57823d71a771a96bd9bcaf4f82f2ec945e306d",
    ipaSha256: "e6afdfd04a90d2388dc4604e7957d3eef87b90a51ca37c5457b8139a54728108",
    runnerSha256: "",
  },
  {
    version: "0.0.34",
    apkSha256: "4dcee4f6a7359847d081c5e184c57ed100ad135af2e62f3abfc7b0defaa1153c",
    ipaSha256: "c2a26ca065c85e9f8d5cfcd6dbad1dbaf3ce38b18d770b0983f7bad62129e4a3",
    runnerSha256: "",
  },
  {
    version: "0.0.33",
    apkSha256: "7289eba90b22890d3c36e05e99db72a545fa4becdf46df079885783a919e6aed",
    ipaSha256: "425dfa4db4ad5a4febc9f05ffc97df38f3a1098ccdd9330adff1c0b5c877697d",
    runnerSha256: "",
  },
  {
    version: "0.0.32",
    apkSha256: "4c4a743af5d18ed58214e64b85986c9e2f2332b015edcf7d9d68a24cd6dfda21",
    ipaSha256: "40f4d9084d3368995b57c0e81c4fe85f38851353da9f789eaff93027aee456a0",
    runnerSha256: "",
  },
  {
    version: "0.0.31",
    apkSha256: "0b5802ada8d9adccdb69ee140ae788b3251832c0605d2f6baa3e9b7a78260764",
    ipaSha256: "e60f8689fb6ddd5c06a5d2ff57569b264f407229afb986258d1ce20326dc24c7",
    runnerSha256: "",
  },
  {
    version: "0.0.30",
    apkSha256: "a1be5e6240f204ee99540e99cc198f7c0b592dbaf3699330c14f6ded7d333ec3",
    ipaSha256: "5ac285dd5be16439d3a8a8973c98606920461acfce489830e54ee20759a7b235",
    runnerSha256: "",
  },
  {
    version: "0.0.29",
    apkSha256: "b33a67c7efa84aca2b07faa965aecb3b1819b4defd441dcc8d3bf7e2af209cd8",
    ipaSha256: "d47c1aea4495270c1489cae361286ea1439c2ba4e7d5bcfd73f66e4580a6c45d",
    runnerSha256: "",
  },
  {
    version: "0.0.28",
    apkSha256: "0f683d5939bc308afe038ea1259eb29997dff38af0795136a281ad305986e40e",
    ipaSha256: "eee7accfbca717bb8b89fafd0676f10d8bb08561c3fbd7a04750c9b12c2a7104",
    runnerSha256: "",
  },
  {
    version: "0.0.27",
    apkSha256: "9966113ae44f38f3cf34544b1375d3c9a3706701edba45a1eec1f220b9c676cc",
    ipaSha256: "8620de6b014df18465876334f9ba8c106292f6c3059370eea2349f1e44db4f4d",
    runnerSha256: "",
  },
  {
    version: "0.0.26",
    apkSha256: "2eb2f156fd27602c85003ab8f6e00d3e06850e84f5453d75b7494aa5bbed7be0",
    ipaSha256: "905df276d2224d31cbc5aa2258d2dcc60eaeb9813727081ddd32c95394fec411",
    runnerSha256: "",
  },
  {
    version: "0.0.25",
    apkSha256: "f727079edb4906e3b7928dbb641e788543e86b11fff3fc1b76f0c51b9c8d6e5d",
    ipaSha256: "d8032cc1cebcb456b7232aa67fc42c89ff62729bacf141aa8f594ce6f8bcd980",
    runnerSha256: "",
  },
  {
    version: "0.0.24",
    apkSha256: "9047795bc6098f4ec687c126123c73c423806a9fd52888af391d6fb5b94ac93f",
    ipaSha256: "1dd3e0370cb8ed01d8e1020558d8a2808f208bd947bafcf6688211eddc928bf8",
    runnerSha256: "",
  },
  {
    version: "0.0.18",
    apkSha256: "fd3c8d9f0b8542eaad56c78b18cf8e5666367b04ae8c4af74d8aa6dd1c8d1834",
    ipaSha256: "2a5eec63bce2f9dfc227c0732fcce67378305e945604d5eedd0e3df48e37fd39",
    runnerSha256: "",
  },
  {
    version: "0.0.17",
    apkSha256: "916033440931666644474f227c8e39d13d9c80c3515e4292cc5581fd5bd4cc2f",
    ipaSha256: "e4dcf064d024f2371b8fd79281000e2d49751ef95b8817d1494d685aeda746ac",
    runnerSha256: "",
  },
];

/**
 * Dedicated, mutable "nightly" checksum slot — the current state of `main`.
 *
 * This is the ONLY entry the nightly checksum job overwrites in place. It is
 * intentionally NOT part of RELEASE_CHECKSUM_REGISTRY: keeping it separate is
 * what makes it structurally impossible for nightly to corrupt a tagged release
 * entry (the #3784 failure mode). Because no resolver consults it, pinning
 * `AUTOMOBILE_VERSION=nightly` is treated as an unknown version and fails closed
 * — there is no published, downloadable nightly asset to verify against. This
 * slot exists purely as a drift record: the nightly workflow compares a fresh
 * `main` build against these values and opens a PR when they diverge.
 *
 * The `version: "nightly"` sentinel is how scripts/generate-release-constants.sh
 * (checksum-only mode) and .github/workflows/nightly.yml target this entry
 * without touching registry[0].
 */
export const NIGHTLY_CHECKSUM_ENTRY: ReleaseChecksumEntry = {
  version: "nightly",
  apkSha256: "609cd70dd7d16fa9d89356560b61f653945991270ada3795c8e3dd0a6b82a637",
  ipaSha256: "de56a5f7298db797b1ef406e01cad0edc52a6677390109e12ad25e79836798f8",
  runnerSha256Target: "xctest",
  videoJarSha256: "092ad380e2cc80e763f1d91944113a79e343d8514178439bb2016bf52d9b5e92",
  runnerSha256: "fdd3c91644da7364f3e6fc669feab6963989fc12760ecd4a856dceadaa737ef3",
};

/**
 * Resolve a checksum from the registry.
 * - "latest" → registry[0] (most recent validated build)
 * - pinned version (e.g. "0.0.18") → exact match lookup
 * - unknown version or empty registry → ""
 */
export function resolveChecksum(
  version: string,
  platform: "android" | "ios",
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  if (registry.length === 0) {
    return "";
  }
  const normalized = version.trim().toLowerCase();
  const entry =
    normalized === LATEST_RELEASE_VERSION
      ? registry[0]
      : registry.find((e) => e.version === version);
  if (!entry) {
    return "";
  }
  return platform === "android" ? entry.apkSha256 : entry.ipaSha256;
}

/**
 * The registry entry for the pinned version (`AUTOMOBILE_VERSION`), or the
 * latest validated build when unpinned. Returns `undefined` when the registry
 * is empty or the pin is unknown. Shared entry-selection for the per-field
 * `resolve*Checksum` resolvers below, which differ only in which field they read
 * and their default. (`resolveChecksum` above takes an explicit version +
 * platform and normalizes case, so it stays separate.)
 */
function entryForPinnedVersion(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): ReleaseChecksumEntry | undefined {
  if (registry.length === 0) {
    return undefined;
  }
  const pinned = resolvePinnedVersion(env);
  return pinned === LATEST_RELEASE_VERSION
    ? registry[0]
    : registry.find((e) => e.version === pinned);
}

export function resolveRunnerChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.runnerSha256 ?? "";
}

/**
 * The registry entry whose `runnerSha256` equals `sha256` (case-insensitive),
 * if any. Lets the pre-launch runner integrity gate tell "the extracted runner
 * is one release old" apart from "the extracted runner is unknown" (#7032).
 */
export function findReleaseByRunnerSha256(
  sha256: string,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): ReleaseChecksumEntry | undefined {
  const normalized = sha256.trim().toLowerCase();
  if (normalized.length === 0) {
    return undefined;
  }
  return registry.find((entry) => entry.runnerSha256.toLowerCase() === normalized);
}

/**
 * Resolve the executable represented by the selected runner checksum.
 * Existing entries omit this field because their hashes were taken from the
 * outer XCTRunner stub before CtrlProxy's code executable was adopted.
 */
export function resolveRunnerChecksumTarget(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): RunnerSha256Target {
  return entryForPinnedVersion(env, registry)?.runnerSha256Target ?? "runner";
}

/**
 * Version of the latest validated release in the registry.
 * Used to construct download URLs for pinned releases.
 */
export function resolveLatestVersion(
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  if (registry.length === 0) {
    return LATEST_RELEASE_VERSION;
  }
  return registry[0].version;
}

// --- Backward-compatible exports derived from RELEASE_VERSION ---

export const RELEASE_VERSION: string = LATEST_RELEASE_VERSION;

/**
 * Resolve a version string to its concrete equivalent. Module-level constants
 * (URLs, on-disk metadata, doctor checks) want a concrete version like
 * "0.0.30", never the placeholder "latest".
 */
export function resolveAssetVersion(
  version: string,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  if (version === LATEST_RELEASE_VERSION) {
    return resolveLatestVersion(registry);
  }
  return version;
}

// --- Hermetic single-version pinning knobs (issue #2746) ---
//
// External CI consumers need one coherent way to pin every AutoMobile component
// to a single version and, optionally, to mirror the release assets off GitHub.
// These pure, env-injectable resolvers are the daemon-side source of truth that
// the Android/iOS clients delegate to (via `ide/status` + the CtrlProxy managers).

/** npm package name of the daemon. */
export const DAEMON_PACKAGE_NAME = "@kaeawc/auto-mobile";

/** Environment variable that pins daemon + APK + IPA to one coherent version. */
export const AUTOMOBILE_VERSION_ENV = ENV.VERSION.name;

/** Environment variable that mirrors the APK/IPA download host for offline CI. */
export const AUTOMOBILE_ASSET_BASE_URL_ENV = ENV.ASSET_BASE_URL.name;

/**
 * Opt-out that permits a plaintext `http://` asset base/bundle URL (issue #4761).
 * DEFAULT = require `https:`; asset downloads over cleartext are a
 * confidentiality/downgrade risk (a network attacker can observe the fetch and,
 * combined with a redirect, weaken the delivery path even though the pinned
 * checksum still blocks substitution). Set to `1`/`true` ONLY for a trusted
 * loopback/dev mirror (e.g. `http://127.0.0.1:8080` or `http://localhost`).
 */
export const AUTOMOBILE_ALLOW_INSECURE_ASSET_URL_ENV = ENV.ALLOW_INSECURE_ASSET_URL.name;

/** Default GitHub Releases base for versioned asset downloads. */
export const DEFAULT_ASSET_BASE_URL = "https://github.com/kaeawc/auto-mobile/releases/download";

type EnvLike = Record<string, string | undefined>;

/** True when the plaintext-http opt-out ({@link AUTOMOBILE_ALLOW_INSECURE_ASSET_URL_ENV}) is set. */
function isInsecureAssetUrlAllowed(env: EnvLike): boolean {
  return readEnvBool(ENV.ALLOW_INSECURE_ASSET_URL, env);
}

/**
 * Enforce `https:` on an asset download URL (issue #4761). Rejects `http://` and
 * any other non-TLS scheme unless {@link AUTOMOBILE_ALLOW_INSECURE_ASSET_URL_ENV}
 * opts into plaintext for a trusted loopback/dev mirror. Throws
 * {@link ActionableError} — used both for the `AUTOMOBILE_ASSET_BASE_URL` mirror
 * and the iOS bundle-URL override.
 *
 * @param label the env var / knob name to name in the error message.
 */
export function assertHttpsAssetUrl(url: string, label: string, env: EnvLike = process.env): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ActionableError(
      `${label} must be an absolute URL, for example https://mirror.example/auto-mobile.`,
    );
  }
  if (parsed.protocol === "https:") {
    return;
  }
  // The opt-out permits plaintext http only; file:, ftp: and other schemes stay rejected.
  if (parsed.protocol === "http:" && isInsecureAssetUrlAllowed(env)) {
    return;
  }
  throw new ActionableError(
    `${label} must use https:// (got ${parsed.protocol}//). Plaintext/non-TLS asset downloads are a ` +
      `confidentiality and downgrade risk. Set ${AUTOMOBILE_ALLOW_INSECURE_ASSET_URL_ENV}=1 to opt out ` +
      `for a trusted loopback/dev mirror.`,
  );
}

/**
 * Resolve the pinned version from `AUTOMOBILE_VERSION`. Returns the trimmed value
 * when set, otherwise the `"latest"` placeholder (which downstream resolvers turn
 * into the concrete newest registry entry). The `latest` sentinel is normalized to
 * lower-case so every sink agrees — `resolveChecksum` matches `latest`
 * case-insensitively but `resolveAssetVersion`/URL building use a strict `===`
 * compare, so an un-normalized `LATEST` would otherwise resolve to a valid checksum
 * yet a 404 URL (an incoherent triple).
 */
export function resolvePinnedVersion(env: EnvLike = process.env): string {
  const trimmed = readEnvTrimmed(ENV.VERSION, env);
  if (!trimmed || trimmed.length === 0) {
    return LATEST_RELEASE_VERSION;
  }
  return trimmed.toLowerCase() === LATEST_RELEASE_VERSION ? LATEST_RELEASE_VERSION : trimmed;
}

/**
 * True when `AUTOMOBILE_VERSION` names a concrete version (not unset, not the
 * `latest` sentinel). Used to decide whether an unverifiable download should
 * fail closed.
 */
export function isExplicitPin(env: EnvLike = process.env): boolean {
  return resolvePinnedVersion(env) !== LATEST_RELEASE_VERSION;
}

/**
 * True when the effective pin resolves to a checksum-bearing registry entry.
 * A `latest` pin is known iff the registry is non-empty; a concrete pin is known
 * iff the registry contains it. A pinned-but-unknown version cannot be
 * integrity-verified — see the fail-closed guards in the CtrlProxy managers.
 */
export function isPinnedVersionKnown(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): boolean {
  const pinned = resolvePinnedVersion(env);
  if (pinned === LATEST_RELEASE_VERSION) {
    return registry.length > 0;
  }
  return registry.some((entry) => entry.version === pinned);
}

/**
 * Resolve the asset download base URL. Returns `AUTOMOBILE_ASSET_BASE_URL`
 * (trimmed, trailing slashes stripped) when set, otherwise the GitHub default.
 */
export function resolveAssetBaseUrl(env: EnvLike = process.env): string {
  const trimmed = readEnvTrimmed(ENV.ASSET_BASE_URL, env);
  if (trimmed && trimmed.length > 0) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new ActionableError(
        `${AUTOMOBILE_ASSET_BASE_URL_ENV} must be an absolute URL, for example https://mirror.example/auto-mobile.`,
      );
    }
    if (trimmed.includes("?") || trimmed.includes("#")) {
      throw new ActionableError(
        `${AUTOMOBILE_ASSET_BASE_URL_ENV} must not include a query string or fragment; ` +
          `use a path-only base URL such as ${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}.`,
      );
    }
    // Require https:// unless the plaintext opt-out is set (issue #4761).
    assertHttpsAssetUrl(`${parsed.origin}${parsed.pathname}`, AUTOMOBILE_ASSET_BASE_URL_ENV, env);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  }
  return DEFAULT_ASSET_BASE_URL;
}

function buildReleaseAssetUrl(
  filename: string,
  version: string,
  baseUrl: string = DEFAULT_ASSET_BASE_URL,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  const assetVersion = resolveAssetVersion(version, registry);
  if (assetVersion === LATEST_RELEASE_VERSION) {
    // Degenerate case: empty registry, no concrete version to key off.
    if (baseUrl === DEFAULT_ASSET_BASE_URL) {
      // Fall back to GitHub's redirecting /latest/download/ endpoint.
      return `https://github.com/kaeawc/auto-mobile/releases/latest/download/${filename}`;
    }
    // A mirror has no redirecting endpoint; use a conventional /latest/ path.
    return `${baseUrl}/latest/${filename}`;
  }
  return `${baseUrl}/${assetVersion}/${filename}`;
}

/** APK download URL honoring `AUTOMOBILE_VERSION` + `AUTOMOBILE_ASSET_BASE_URL`. */
export function resolveApkUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    "control-proxy-debug.apk",
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** iOS IPA download URL honoring `AUTOMOBILE_VERSION` + `AUTOMOBILE_ASSET_BASE_URL`. */
export function resolveIpaUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    "control-proxy.ipa",
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected APK SHA-256 for the pinned version (empty string if unknown). */
export function resolveApkChecksum(env: EnvLike = process.env): string {
  return resolveChecksum(resolvePinnedVersion(env), "android");
}

/** Expected iOS IPA SHA-256 for the pinned version (empty string if unknown). */
export function resolveIpaChecksum(env: EnvLike = process.env): string {
  return resolveChecksum(resolvePinnedVersion(env), "ios");
}

/**
 * Fixed asset filename of the persistent on-device H.264 encoder jar.
 * The same name is used as the CI artifact, the release asset, and the
 * client-side cached file (#3830–#3835).
 */
export const VIDEO_SERVER_JAR_FILENAME = "automobile-video.jar";

/** Fixed GitHub Release asset for the signed universal macOS capture helper. */
export const SCREEN_CAPTURE_HELPER_ARCHIVE_FILENAME = "screen-capture-helper-macos-universal.zip";

/** Fixed GitHub Release asset for the signed universal macOS audio-loopback helper. */
export const AUDIO_LOOPBACK_HELPER_ARCHIVE_FILENAME = "audio-loopback-helper-macos-universal.zip";

/** Fixed GitHub Release asset for the tvOS simulator runner. */
export const TVOS_RUNNER_ARCHIVE_FILENAME = "tvos-runner-macos.zip";

/** Fixed GitHub Release asset for the watchOS simulator runner. */
export const WATCHOS_RUNNER_ARCHIVE_FILENAME = "watchos-runner-macos.zip";

/** Fixed GitHub Release asset for the visionOS simulator runner. */
export const VISIONOS_RUNNER_ARCHIVE_FILENAME = "visionos-runner-macos.zip";

/** Fixed GitHub Release asset for the signed, notarized macOS Network Filter app. */
export const NETWORK_FILTER_ARCHIVE_FILENAME = "automobile-network-filter-macos-universal.zip";

/**
 * video-server jar download URL honoring `AUTOMOBILE_VERSION` +
 * `AUTOMOBILE_ASSET_BASE_URL`, mirroring `resolveApkUrl`/`resolveIpaUrl`.
 */
export function resolveVideoJarUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    VIDEO_SERVER_JAR_FILENAME,
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/**
 * Expected video-server jar SHA-256 for the pinned version. Returns an empty
 * string when unknown — either the pin is absent from the registry, or the
 * matched entry predates jar delivery (no `videoJarSha256`). Callers treat an
 * empty checksum as "unknown → degrade to screenrecord" (#3834).
 */
export function resolveVideoJarChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.videoJarSha256 ?? "";
}

/** Fixed GitHub Release asset for the universal ad-hoc-signed iOS-simulator prototype agent (#10564). */
export const PROTOTYPE_AGENT_DYLIB_FILENAME = "AutoMobilePrototypeAgent.dylib";

/** Download URL for the iOS-simulator prototype-agent dylib. */
export function resolvePrototypeAgentUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    PROTOTYPE_AGENT_DYLIB_FILENAME,
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected prototype-agent dylib SHA-256 for the pinned version; "" when unknown. */
export function resolvePrototypeAgentChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.prototypeAgentSha256 ?? "";
}

/** Fixed GitHub Release asset for the universal ad-hoc-signed iOS-simulator prototype viewer (#12255). */
export const PROTOTYPE_VIEWER_ARCHIVE_FILENAME = "AutoMobilePrototypeViewer.zip";

/** Download URL for the iOS-simulator prototype-viewer archive. */
export function resolvePrototypeViewerUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    PROTOTYPE_VIEWER_ARCHIVE_FILENAME,
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected prototype-viewer archive SHA-256 for the pinned version; "" when unknown. */
export function resolvePrototypeViewerChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.prototypeViewerSha256 ?? "";
}

/** Download URL for the signed macOS ScreenCaptureKit helper archive. */
export function resolveScreenCaptureHelperUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    SCREEN_CAPTURE_HELPER_ARCHIVE_FILENAME,
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected archive SHA-256 for the selected screen-capture-helper release. */
export function resolveScreenCaptureHelperChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.screenCaptureHelperSha256 ?? "";
}

/** Download URL for the signed macOS CoreAudio helper archive. */
export function resolveAudioLoopbackHelperUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    AUDIO_LOOPBACK_HELPER_ARCHIVE_FILENAME,
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected archive SHA-256 for the selected audio-loopback-helper release. */
export function resolveAudioLoopbackHelperChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.audioLoopbackHelperSha256 ?? "";
}

/** Download URL for the tvOS simulator runner archive. */
export function resolveTvosRunnerUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    TVOS_RUNNER_ARCHIVE_FILENAME,
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected archive SHA-256 for the selected tvOS runner release. */
export function resolveTvosRunnerChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.tvosRunnerSha256 ?? "";
}

/** Download URL for the watchOS simulator runner archive. */
export function resolveWatchosRunnerUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    WATCHOS_RUNNER_ARCHIVE_FILENAME,
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected archive SHA-256 for the selected watchOS runner release; "" when unknown. */
export function resolveWatchosRunnerChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.watchosRunnerSha256 ?? "";
}

/** Download URL for the visionOS simulator runner archive. */
export function resolveVisionosRunnerUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    VISIONOS_RUNNER_ARCHIVE_FILENAME,
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected archive SHA-256 for the selected visionOS runner release; "" when unknown. */
export function resolveVisionosRunnerChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.visionosRunnerSha256 ?? "";
}

/** Download URL for the signed macOS Network Filter app archive. */
export function resolveNetworkFilterUrl(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    NETWORK_FILTER_ARCHIVE_FILENAME,
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected archive SHA-256 for the selected Network Filter release (empty if unknown). */
export function resolveNetworkFilterChecksum(
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return entryForPinnedVersion(env, registry)?.networkFilterSha256 ?? "";
}

/** Android ABIs the deviceCondition memory-pressure payload is released for (#16402). */
export type LmkPressureAbi = "arm64-v8a" | "x86_64";

/** Fixed GitHub Release asset name of each ABI's memory-pressure payload. */
export const LMK_PRESSURE_ASSET_FILENAMES: Readonly<Record<LmkPressureAbi, string>> = {
  "arm64-v8a": "automobile-lmk-pressure-arm64-v8a",
  x86_64: "automobile-lmk-pressure-x86_64",
};

/** Download URL of one ABI's memory-pressure payload for the pinned version. */
export function resolveLmkPressureUrl(
  abi: LmkPressureAbi,
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  return buildReleaseAssetUrl(
    LMK_PRESSURE_ASSET_FILENAMES[abi],
    resolvePinnedVersion(env),
    resolveAssetBaseUrl(env),
    registry,
  );
}

/** Expected SHA-256 of one ABI's memory-pressure payload; "" when the release predates it. */
export function resolveLmkPressureChecksum(
  abi: LmkPressureAbi,
  env: EnvLike = process.env,
  registry: ReleaseChecksumEntry[] = RELEASE_CHECKSUM_REGISTRY,
): string {
  const entry = entryForPinnedVersion(env, registry);
  return (
    (abi === "arm64-v8a" ? entry?.lmkPressureArm64Sha256 : entry?.lmkPressureX8664Sha256) ?? ""
  );
}

/**
 * Concrete `@kaeawc/auto-mobile@<version>` install specifier for user-facing
 * advice. Never yields the floating `@latest` tag (which causes silent version
 * drift between a human-started daemon and a pinned runner, #2746) — it resolves
 * `AUTOMOBILE_VERSION`, falling back to the concrete newest registry entry.
 */
export function resolveDaemonInstallSpecifier(env: EnvLike = process.env): string {
  return `${DAEMON_PACKAGE_NAME}@${resolveAssetVersion(resolvePinnedVersion(env))}`;
}

export const APK_URL: string = resolveApkUrl({});
export const APK_SHA256_CHECKSUM: string = resolveApkChecksum({});

export const IOS_CTRL_PROXY_RELEASE_VERSION: string = RELEASE_VERSION;
export const IOS_CTRL_PROXY_IPA_URL: string = resolveIpaUrl({});
export const IOS_CTRL_PROXY_SHA256_CHECKSUM: string = resolveIpaChecksum({});
export const IOS_CTRL_PROXY_APP_HASH: string = ""; // Hash of AutoMobileTest.app (device build), empty = skip verification
// SHA256 of the simulator runner executable, empty = skip verification. The
// per-release target records whether that is the legacy XCTRunner stub or the
// CtrlProxy xctest executable.
export const IOS_CTRL_PROXY_RUNNER_SHA256_CHECKSUM: string = resolveRunnerChecksum({});

/** Empty until the first release dry-run pins the audio-loopback archive. */
export const AUDIO_LOOPBACK_HELPER_SHA256_CHECKSUM: string = resolveAudioLoopbackHelperChecksum({});
