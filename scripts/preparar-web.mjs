#!/usr/bin/env node
// Copia os arquivos do PWA da raiz do repo (fonte única da verdade)
// para www/, que é o webDir do Capacitor. www/ é gerado: não editar à mão
// nem commitar (está no .gitignore).
import { cp, mkdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const destino = join(raiz, "www");

// Arquivos/pastas do cliente web que vão dentro do APK.
// (README, SETUP, supabase/, android/, scripts/ etc. ficam de fora.)
const itens = [
  "index.html",
  "app.js",
  "styles.css",
  "config.js",
  "sw.js",
  "manifest.webmanifest",
  "icons",
];

await rm(destino, { recursive: true, force: true });
await mkdir(destino, { recursive: true });

for (const item of itens) {
  const origem = join(raiz, item);
  try {
    await stat(origem);
  } catch {
    console.error(`preparar-web: faltando ${item} na raiz do repo`);
    process.exit(1);
  }
  await cp(origem, join(destino, item), { recursive: true });
  console.log(`preparar-web: ${item} -> www/${item}`);
}

console.log("preparar-web: www/ pronto para `npx cap sync android`");
