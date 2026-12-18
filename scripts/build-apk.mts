/** 套壳 APK 构建:javac → d8 → aapt2 → zipalign → apksigner → adb install
 *  不依赖 Gradle/Android Studio,只用最小 SDK 件(build-tools 34 + platform-34 android.jar + JDK)。
 *  构建时把 demo/ 静态壳与 demo_out/u1_shared_data.json(引擎脱敏数据)复制进 assets/www,
 *  APK 离线独立可跑;产物 android/jdo-car-agent.apk。
 *  前置:SDK 件位于 ANDROID_SDK(默认 D:/Software/android-sdk);JDK 在 PATH(javac/jar/keytool)。
 *  运行:node scripts/build-apk.mts [--install]   (--install=构建后安装到已连接设备) */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, existsSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ANDROID = join(ROOT, "android");
const BUILD = join(ANDROID, "build");
const SDK = process.env.ANDROID_SDK || "D:/Software/android-sdk";
const BT = join(SDK, "build-tools/34.0.0");
const PLATFORM_JAR = join(SDK, "platforms/android-34/android.jar");
const APK_OUT = join(ANDROID, "jdo-car-agent.apk");
const KS = join(ANDROID, "debug.keystore");
const KS_PASS = "jdoagent";
const DO_INSTALL = process.argv.includes("--install");

/** 外部命令:非零退出时抛错并原样贴出输出(报错全文不转述) */
function run(cmd: string, args: string[], label: string): void {
  console.log(`  · ${label}`);
  /* Windows 下 .bat(d8/apksigner 是批处理壳)必须经 shell 调起;本项目路径无空格,直接拼接安全 */
  const isBat = cmd.toLowerCase().endsWith(".bat");
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 180000, cwd: ANDROID, shell: isBat });
  if (r.error || r.status !== 0) {
    const out = `${r.stdout || ""}${r.stderr || ""}`.trim();
    throw new Error(`${label} 失败(exit=${r.status}${r.error ? ` spawn=${r.error.message}` : ""}):\n${out.split("\n").slice(-15).join("\n")}`);
  }
}

function main(): void {
  if (!existsSync(PLATFORM_JAR)) {
    throw new Error(`android.jar 不存在:${PLATFORM_JAR}(设 ANDROID_SDK 或先下最小组件,来源见 README)`);
  }

  /* ===== 0. 干净构建目录 + 打包 assets(壳 + 脱敏数据回放) ===== */
  console.log("== 0/6 准备 assets(复制 demo 壳 + U1 脱敏数据)==");
  rmSync(BUILD, { recursive: true, force: true });
  mkdirSync(join(BUILD, "assets/www"), { recursive: true });
  mkdirSync(join(BUILD, "obj"), { recursive: true });
  mkdirSync(join(BUILD, "dexout"), { recursive: true });
  cpSync(join(ROOT, "demo"), join(BUILD, "assets/www"), { recursive: true });
  const u1 = join(ROOT, "demo_out/u1_shared_data.json");
  if (existsSync(u1)) {
    cpSync(u1, join(BUILD, "assets/www/u1_shared_data.json"));
  } else {
    writeFileSync(join(BUILD, "assets/www/u1_shared_data.json"), "{}");
  }

  /* ===== 1. javac:MainActivity → class(以 android.jar 为 bootclasspath,Java 8 字节码) ===== */
  console.log("== 1/6 javac 编译 ==");
  run("javac", [
    "-source", "1.8", "-target", "1.8",
    "-nowarn",
    "-bootclasspath", PLATFORM_JAR,
    "-d", join(BUILD, "obj"),
    join(ANDROID, "java/com/jdo/caragent/MainActivity.java")
  ], "javac MainActivity");

  /* ===== 2. d8:class → classes.dex =====
   * 直接 java 调 d8.jar(绕开 .bat 壳);注意:JDK21 javac 生成的匿名内部类会触发
   * build-tools 34 的 R8 8.2.2 NPE,因此 MainActivity 一律用具名静态内部类,不用匿名类。 */
  console.log("== 2/6 d8 打 dex ==");
  const classFiles = readdirSync(join(BUILD, "obj/com/jdo/caragent")).filter((f) => f.endsWith(".class"))
    .map((f) => join(BUILD, "obj/com/jdo/caragent", f));
  run("java", ["-cp", join(BT, "lib/d8.jar"), "com.android.tools.r8.D8",
    "--release", "--min-api", "24", "--lib", PLATFORM_JAR,
    "--output", join(BUILD, "dexout"), ...classFiles], "d8 dex");

  /* ===== 3. aapt2 link:清单 + assets → 未签名 APK ===== */
  console.log("== 3/6 aapt2 打包(清单+assets)==");
  run(join(BT, "aapt2.exe"), [
    "link", "-o", join(BUILD, "unsigned.apk"),
    "--manifest", join(ANDROID, "AndroidManifest.xml"),
    "-I", PLATFORM_JAR,
    "-A", join(BUILD, "assets"),
    "--min-sdk-version", "24", "--target-sdk-version", "34",
    "--version-code", "1", "--version-name", "0.1.0"
  ], "aapt2 link");

  /* classes.dex 追加进 APK(JDK jar 可更新 zip 条目;附加 MANIFEST 无碍 v2 签名) */
  run("jar", ["uf", join(BUILD, "unsigned.apk"), "-C", join(BUILD, "dexout"), "classes.dex"], "jar 追加 classes.dex");

  /* ===== 4. zipalign 对齐 ===== */
  console.log("== 4/6 zipalign ==");
  run(join(BT, "zipalign.exe"), ["-f", "4", join(BUILD, "unsigned.apk"), join(BUILD, "aligned.apk")], "zipalign");

  /* ===== 5. 签名(首次运行生成自用 keystore)===== */
  console.log("== 5/6 apksigner 签名 ==");
  if (!existsSync(KS)) {
    console.log("  · 生成演示自用 keystore(debug.keystore)");
    run("keytool", ["-genkeypair", "-keystore", KS, "-alias", "jdoagent",
      "-keyalg", "RSA", "-keysize", "2048", "-validity", "10950",
      "-storepass", KS_PASS, "-keypass", KS_PASS,
      "-dname", "CN=JDO Car Agent Demo, O=jdo-shop-agent"], "keytool genkeypair");
  }
  run(join(BT, "apksigner.bat"), ["sign",
    "--ks", KS, "--ks-pass", `pass:${KS_PASS}`, "--key-pass", `pass:${KS_PASS}`,
    "--out", APK_OUT, join(BUILD, "aligned.apk")], "apksigner sign");
  run(join(BT, "apksigner.bat"), ["verify", "--print-certs", APK_OUT], "apksigner verify");

  /* ===== 6. 产物 + 可选安装 ===== */
  const size = (statSync(APK_OUT).size / 1024).toFixed(0);
  console.log(`== 6/6 完成:${APK_OUT}(${size} KB)==`);
  if (DO_INSTALL) {
    console.log("  · adb install -r …");
    run("adb", ["install", "-r", APK_OUT], "adb install");
    console.log("  · 启动:adb shell am start -n com.jdo.caragent/.MainActivity");
  }
}

main();
