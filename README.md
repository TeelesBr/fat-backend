# FAT — Backend semiautomático (Pix + alerta no Telegram)

Quando o cliente paga o Pix, o Mercado Pago avisa este backend, que te manda
um alerta no Telegram com os dados do pedido e um link pronto pra responder o
cliente. Você cria a conta no painel e envia usuário/senha. **Este backend não
acessa o painel** — quando a API do Digital Conex chegar, a gente automatiza essa
última parte.

## O que você precisa criar (uma vez)

### 1) Conta no Mercado Pago (Pix)
- Acesse https://www.mercadopago.com.br/developers
- "Suas integrações" → crie uma aplicação → **Credenciais de produção**
- Copie o **Access Token** → vai em `MP_ACCESS_TOKEN`
- Garanta que sua **chave Pix** está cadastrada na conta Mercado Pago

### 2) Bot do Telegram (pro seu alerta de venda)
- No Telegram, fale com **@BotFather** → `/newbot` → escolha um nome → copie o **token** → `TELEGRAM_BOT_TOKEN`
- Mande qualquer mensagem pro seu bot recém-criado
- Abra no navegador: `https://api.telegram.org/bot<SEU_TOKEN>/getUpdates`
  e copie o número em `"chat":{"id": ... }` → `TELEGRAM_CHAT_ID`
  (alternativa: fale com **@userinfobot** que ele te diz seu id)

### 3) Publicar o backend (escolha um — recomendo Railway)
**Railway** (https://railway.app):
1. Crie conta → New Project → Deploy from GitHub (ou suba a pasta)
2. Em **Variables**, cole as variáveis do `.env.example` com seus valores
3. Em **Settings → Networking → Generate Domain**, copie a URL gerada
4. Cole essa URL em `PUBLIC_URL` (sem barra no final) e faça redeploy

**Render** (https://render.com) funciona igual: New Web Service → Build `npm install` → Start `npm start` → adicione as variáveis.

### 4) Ligar o site no backend
No `index.html`, no topo do `CONFIG`, preencha:
```js
apiBase: "https://sua-url-do-backend",  // a mesma do PUBLIC_URL
```
Com isso o site para de simular e passa a gerar Pix de verdade, com
confirmação automática.

## Rodar local (teste)
```bash
npm install
# crie um arquivo .env com os valores, ou exporte as variáveis
node server.js
```
Obs.: o webhook do Mercado Pago precisa de uma URL pública (https). Local, use
algo como ngrok pra testar, ou teste já publicado.

## Segurança
- O `MP_ACCESS_TOKEN` e o token do painel ficam **só aqui no servidor**, nunca no site.
- Quando terminarmos os testes, **gere uma chave nova** no painel/Mercado Pago.
