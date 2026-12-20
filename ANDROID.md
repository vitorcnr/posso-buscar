# Posso Buscar no Android (APK direto, sem loja, 100% grátis)

O app Android é o mesmo PWA da raiz do repo empacotado com
[Capacitor](https://capacitorjs.com) + o plugin gratuito
`@capacitor-community/background-geolocation`, que mantém a localização
atualizando em segundo plano (com uma notificação fixa enquanto compartilha).
O APK é compilado de graça pelo GitHub Actions e distribuído por link direto —
sem Play Store e sem custo.

- `appId`: `io.github.vitorcnr.possobuscar`
- Fonte única da verdade: os arquivos web da raiz (`index.html`, `app.js`,
  `styles.css`, `config.js`, `sw.js`, `manifest.webmanifest`, `icons/`).
  `scripts/preparar-web.mjs` copia tudo para `www/` (gerado, fora do git),
  que é o `webDir` do Capacitor. **Não edite `www/` à mão.**
- `android.useLegacyBridge: true` no `capacitor.config.json` é obrigatório:
  sem ele os callbacks de localização param depois de ~5 min em segundo plano.
- O envio da posição ao Supabase em segundo plano deve usar o `CapacitorHttp`
  (já vem no `@capacitor/core` e está habilitado no config; o pacote separado
  `@capacitor/http` foi descontinuado), porque o Android limita requisições do
  WebView em segundo plano.

## Baixar e instalar (para os amigos)

1. Abra a release **android-latest** do repositório no GitHub pelo celular:
   `https://github.com/vitorcnr/posso-buscar/releases/tag/android-latest`
2. Baixe o APK:
   - `posso-buscar.apk` — versão release assinada (a ideal, quando existir);
   - `posso-buscar-debug.apk` — versão debug, só enquanto a assinatura de
     release não estiver configurada (ver abaixo).
3. Toque no arquivo baixado para instalar. Na primeira vez o Android vai
   pedir para permitir **instalar apps desconhecidos** para o navegador/
   gerenciador de arquivos usado — permita só para esse app e confirme.
4. Abra o Posso Buscar, entre com a conta normalmente e ligue o
   compartilhamento de localização.
5. Conceda as permissões quando pedidas:
   - **Localização: "Permitir o tempo todo"** (em alguns aparelhos isso só
     aparece em Configurações → Apps → Posso Buscar → Permissões →
     Localização, depois de conceder "durante o uso");
   - **Notificações: permitir** (Android 13+) — é a notificação fixa
     "compartilhando localização" que mantém o serviço vivo em segundo plano.
6. Se o aparelho tiver economia de bateria agressiva (Xiaomi, Samsung etc.),
   vale tirar o Posso Buscar da otimização de bateria
   (Configurações → Apps → Posso Buscar → Bateria → Sem restrições).

### Limites honestos

- **Fechar à força** (Configurações → Apps → Forçar parada, ou arrastar para
  fora em alguns aparelhos) mata o serviço: a localização para até abrir o
  app de novo. Minimizar/trocar de app, não.
- Reiniciar o celular também para o compartilhamento até abrir o app.
- A localização continua só entre amigos mútuos com compartilhamento ligado,
  igual ao PWA.

## Gerar um APK novo

Automático: todo push na `main` que toque arquivos do app (web, `android/`,
`package.json`, workflow etc.) dispara `.github/workflows/android-apk.yml`,
que compila e atualiza a release `android-latest` + o artifact do run.

Manual: GitHub → aba **Actions** → **Android APK** → **Run workflow**.

Local (opcional, precisa Node 24+, JDK 21 e Android SDK):

```sh
npm install
npm run android:apk-debug     # APK em android/app/build/outputs/apk/debug/
```

## Assinatura: fazer uma vez, guardar para sempre ⚠️

O Android só aceita **atualizar** um app se o APK novo tiver a **mesma
assinatura** do instalado. Sem keystore próprio, o CI gera APK **debug**
assinado com uma chave temporária do runner: funciona para testar, mas cada
build novo pode exigir **desinstalar antes de instalar** a versão nova
(perde login salvo). Antes de espalhar para os amigos, configure a assinatura
de release — é grátis e leva 5 minutos:

1. Gere o keystore **uma única vez**, fora do repo (precisa de um JDK;
   `keytool` vem com ele). Escolha senhas fortes e guarde-as num gerenciador
   de senhas junto com o arquivo — **perder o keystore = nunca mais conseguir
   atualizar o app instalado nos amigos** (teriam que desinstalar/reinstalar):

   ```sh
   mkdir -p ~/.android-release.local
   keytool -genkeypair -v \
     -keystore ~/.android-release.local/posso-buscar.keystore \
     -alias posso-buscar \
     -keyalg RSA -keysize 2048 -validity 10000
   ```

   (Ele pergunta a senha do keystore, a senha da chave — pode ser a mesma —
   e nome/organização, que podem ser qualquer coisa.)

2. Cadastre 4 secrets no GitHub (repo → Settings → Secrets and variables →
   Actions → New repository secret). **Nunca** commite o keystore nem as
   senhas; `.gitignore` já bloqueia `*.keystore`, `*.jks` e
   `.android-release.local/`:

   | Secret | Valor |
   |---|---|
   | `ANDROID_KEYSTORE_BASE64` | saída de `base64 -w0 ~/.android-release.local/posso-buscar.keystore` |
   | `ANDROID_KEYSTORE_PASSWORD` | senha do keystore |
   | `ANDROID_KEY_ALIAS` | `posso-buscar` |
   | `ANDROID_KEY_PASSWORD` | senha da chave |

3. Rode o workflow de novo (Actions → Android APK → Run workflow). Com os
   secrets presentes ele compila também o `posso-buscar.apk` (release
   assinado, minificado) e publica na release `android-latest`. Sem os
   secrets, publica só o debug — nada quebra.

Quem instalou o APK debug vai precisar desinstalar uma vez para passar para o
release assinado (assinaturas diferentes). Depois disso, atualizações são só
baixar o APK novo e instalar por cima.

## Estrutura

| Arquivo | O quê |
|---|---|
| `package.json` / `package-lock.json` | Capacitor 9.2 + plugin background-geolocation 2.0.1 (par compatível: plugin v2 ↔ Capacitor 9) |
| `capacitor.config.json` | appId, nome, `webDir: www`, `useLegacyBridge`, CapacitorHttp |
| `scripts/preparar-web.mjs` | copia o PWA da raiz para `www/` |
| `scripts/gerar-icones-pwa.py` | gera `icons/icon-180/192/512.png` a partir do desenho do `icons/icon.svg` (Pillow) |
| `scripts/gerar-icones-android.py` | gera ícones/splash Android a partir de `icons/icon-512.png` (Pillow) |
| `android/` | projeto Android gerado pelo Capacitor (permissões de localização/notificação no `AndroidManifest.xml`; o serviço do plugin entra pelo manifest do próprio plugin) |
| `.github/workflows/android-apk.yml` | CI gratuito: Node 24 + JDK 21 + Android SDK 37 → APK debug (+ release se houver secrets) → artifact + release `android-latest` |
| `.github/workflows/icones-pwa.yml` | CI gratuito: gera os PNGs do PWA e commita de volta na `main` se mudarem |

**Binários são gerados no CI, não commitados à mão:** os PNGs de
ícone/splash em `android/app/src/main/res/` e o
`android/gradle/wrapper/gradle-wrapper.jar` estão no `.gitignore`; o
workflow do APK roda os scripts de ícones (Pillow) e `gradle wrapper`
(versão do `gradle-wrapper.properties`) antes de compilar. Já os
`icons/*.png` do PWA são commitados pelo workflow `icones-pwa.yml`
quando o `icon.svg` ou o script mudam. Para build local manual, rode
antes `python3 scripts/gerar-icones-pwa.py`,
`python3 scripts/gerar-icones-android.py` e, se o jar não existir,
`gradle wrapper` dentro de `android/`.

Versão do APK: `versionCode` = número do run do CI, `versionName` =
`1.0.<run>` (variáveis `VERSION_CODE`/`VERSION_NAME` lidas no
`android/app/build.gradle`).
