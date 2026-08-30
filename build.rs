fn main() {
    println!("cargo:rerun-if-changed=src/ui");
    println!("cargo:rerun-if-changed=translations");
    slint_build::compile("src/ui/main.slint").expect("failed to compile Slint UI");
}
