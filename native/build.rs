// Packs the viewer (the page your phone opens) into the program: every file ready to send,
// plain and compressed, so nothing is read from disk or compressed while Ghost runs.
use base64::Engine;
use sha2::Digest;
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    let mut list: Vec<_> = std::fs::read_dir(dir).expect("the viewer's folder").map(|e| e.unwrap().path()).collect();
    list.sort();
    for p in list {
        if p.is_dir() { walk(&p, out) } else { out.push(p) }
    }
}

/// Without NASM the video part still builds, only several times slower at packing pictures, and says nothing.
fn fast_video() {
    println!("cargo:rerun-if-env-changed=PATH");
    let (arch, profile) = (std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default(), std::env::var("PROFILE").unwrap_or_default());
    if arch == "x86_64" && profile == "release" && std::process::Command::new("nasm").arg("-v").output().is_err() {
        panic!("Ghost needs NASM to build its fast video part: install it from https://www.nasm.us (Windows: choco install nasm; Linux: sudo apt install nasm) and add it to PATH");
    }
}

fn main() {
    fast_video();
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../desktop/public");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    println!("cargo:rerun-if-changed={}", root.display());
    let mut files = vec![];
    walk(&root, &mut files);
    let mut code = String::from("static FILES: &[File] = &[\n");
    for (i, path) in files.iter().enumerate() {
        println!("cargo:rerun-if-changed={}", path.display());
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        let (kind, pack) = match ext {
            "html" => ("text/html; charset=utf-8", true),
            "js" => ("text/javascript; charset=utf-8", true),
            "css" => ("text/css; charset=utf-8", true),
            "svg" => ("image/svg+xml", true),
            "webmanifest" => ("application/manifest+json", true),
            "txt" => ("text/plain; charset=utf-8", true),
            "png" => ("image/png", false),
            "woff2" => ("font/woff2", false),
            _ => continue,
        };
        let body = std::fs::read(path).unwrap();
        let name = path.strip_prefix(&root).unwrap().to_str().unwrap().replace('\\', "/");
        let tag = &base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(&body))[..22];
        let (mut br, mut gz) = (vec![], vec![]);
        if pack {
            let params = brotli::enc::BrotliEncoderParams { quality: 11, ..Default::default() };
            brotli::BrotliCompress(&mut &body[..], &mut br, &params).unwrap();
            let mut e = flate2::write::GzEncoder::new(&mut gz, flate2::Compression::best());
            e.write_all(&body).unwrap();
            e.finish().unwrap();
        }
        for (end, data) in [("raw", &body), ("br", &br), ("gz", &gz)] {
            std::fs::write(out.join(format!("{i}.{end}")), data).unwrap();
        }
        writeln!(code, "File {{ name: \"/{name}\", kind: \"{kind}\", tag: \"\\\"{tag}\\\"\", html: {}, body: include_bytes!(concat!(env!(\"OUT_DIR\"), \"/{i}.raw\")), br: include_bytes!(concat!(env!(\"OUT_DIR\"), \"/{i}.br\")), gz: include_bytes!(concat!(env!(\"OUT_DIR\"), \"/{i}.gz\")) }},", ext == "html").unwrap();
    }
    code.push_str("];\n");
    std::fs::write(out.join("files.rs"), code).unwrap();

    // The program's icon, name and version, as Windows shows them.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let version = std::env::var("CARGO_PKG_VERSION").unwrap();
        let numbers = version.replace('.', ",");
        let here = Path::new(env!("CARGO_MANIFEST_DIR"));
        let slash = |p: PathBuf| p.display().to_string().replace('\\', "/");
        let rc = format!(
            r#"1 ICON "{icon}"
1 24 "{manifest}"
1 VERSIONINFO
FILEVERSION {numbers},0
PRODUCTVERSION {numbers},0
FILEOS 0x40004
FILETYPE 0x1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "CompanyName", "Ghost"
      VALUE "FileDescription", "Ghost"
      VALUE "FileVersion", "{version}"
      VALUE "InternalName", "Ghost"
      VALUE "LegalCopyright", "Ghost (MIT license)"
      VALUE "OriginalFilename", "Ghost.exe"
      VALUE "ProductName", "Ghost"
      VALUE "ProductVersion", "{version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#,
            icon = slash(here.join("../desktop/build/icon.ico")),
            manifest = slash(here.join("assets/ghost.manifest")),
        );
        let rc_file = out.join("ghost.rc");
        std::fs::write(&rc_file, rc).unwrap();
        println!("cargo:rerun-if-changed=assets/ghost.manifest");
        // Finds windres or Microsoft's rc by itself.
        embed_resource::compile(&rc_file, embed_resource::NONE).manifest_required().expect("the icon and version");
        // Built with MinGW: openh264 is C++, and its library goes inside Ghost.exe instead of next to it.
        // A folder with only the static one, looked in first, settles which one the linker takes.
        if std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|e| e == "gnu") {
            let found = std::process::Command::new("x86_64-w64-mingw32-g++").arg("-print-file-name=libstdc++.a").output().expect("MinGW");
            let only = out.join("static");
            std::fs::create_dir_all(&only).unwrap();
            std::fs::copy(String::from_utf8_lossy(&found.stdout).trim(), only.join("libstdc++.a")).expect("libstdc++.a");
            println!("cargo:rustc-link-arg-bins=-L{}", only.display());
        }
    }
}
