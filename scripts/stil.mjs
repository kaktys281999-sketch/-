// Поднять стиль ERG «Шариковая ручка» в приложении. node scripts/stil.mjs [папка ERG-stil]
// Берёт готовый набор из Vibecoding/ERG-stil/stil. Стили ложатся в app/stil и собираются вместе с приложением, шрифты, кадры клавиш и знак в public/stil.
// Адреса внутри стилей становятся полными, /stil/…, поэтому заготовленные klavishi.js кадры и кадры из стилей это одни и те же файлы.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const from = join(process.argv[2] || join(homedir(), "Documents/Vibecoding/ERG-stil"), "stil");
rmSync("public/stil", { recursive: true, force: true });
mkdirSync("public/stil/shrifty", { recursive: true });
mkdirSync("app/stil", { recursive: true });
for (const f of ["martian.woff2", "flexw.woff2", "mono.woff2"]) cpSync(join(from, "shrifty", f), `public/stil/shrifty/${f}`);
cpSync(join(from, "kl"), "public/stil/kl", { recursive: true });
cpSync(join(from, "klavishi.js"), "public/stil/klavishi.js");
const put = (css) => css.replace(/url\((["']?)(?!data:|["']?\/|#|shtrih\.css)([^)"']+)\1\)/g, "url(/stil/$2)");
for (const f of ["erg.css", "klavishi.css"]) writeFileSync(`app/stil/${f}`, put(readFileSync(join(from, f), "utf8")).replace("@import url(shtrih.css)", '@import "./shtrih.css"'));
writeFileSync("app/stil/shtrih.css", readFileSync(join(from, "shtrih.css"), "utf8"));
console.log(readFileSync(join(from, "klavishi.js"), "utf8").match(/ERG [\d.]+/)?.[0], "в приложении,", readdirSync("public/stil/kl").length, "кадров");
