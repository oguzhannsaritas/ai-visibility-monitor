// Provision a password as a private local file; never print it or overwrite anything.
import { randomBytes } from "node:crypto";
import { mkdirSync, lstatSync, writeFileSync, chmodSync } from "node:fs";
import { resolve, join } from "node:path";
const dir = resolve(process.argv[2] || "secrets");
mkdirSync(dir, { mode: 0o700, recursive: true });
const s = lstatSync(dir);
if (!s.isDirectory() || s.isSymbolicLink() || (s.mode & 0o077) !== 0)
  throw Error("Özel, mode 0700 bir dizin seçin.");
const file = join(dir, "operator-password.txt");
writeFileSync(file, randomBytes(36).toString("base64url") + "\n", {
  mode: 0o400,
  flag: "wx",
});
// Compose file-backed secrets retain the host mode. Directory 0700 protects host access;
// the read-only container mount must be readable by its unprivileged app user.
chmodSync(file, 0o444);
console.log("Operatör parolası oluşturuldu (değer yazdırılmadı): " + file);
