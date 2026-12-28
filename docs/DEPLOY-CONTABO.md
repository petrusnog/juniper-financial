# Deploy no VPS Contabo (Ubuntu 22.04/24.04)

O juniper-financial é um site **estático** (`index.html`, `style.css`, `app.js`). Basta um servidor web servindo esses arquivos. Aqui usamos o **Caddy**, que emite e renova o HTTPS sozinho.

> **Importante: onde ficam os dados.** Fora do artefato Claude, os dados ficam no `localStorage` do navegador, por navegador e por aparelho. O servidor só entrega a página; ele **não guarda seus lançamentos**. Use a aba **Dados** para exportar backups e para levar a base de um navegador/aparelho para outro. Para dados centralizados no servidor é preciso um backend (ver "Próximo passo").

## O que você precisa

- O VPS Contabo com Ubuntu e acesso SSH (o IP e a senha do `root` vêm no e-mail de ativação).
- Um domínio ou subdomínio (ex.: `financeiro.seudominio.com`) com registro **A** apontando para o IP do VPS. Sem domínio não há HTTPS, e a senha do acesso trafegaria sem criptografia.

## 1. Primeiro acesso e segurança básica

```bash
ssh root@IP_DO_VPS
apt update && apt upgrade -y

# usuário comum com sudo
adduser deploy
usermod -aG sudo deploy
rsync --archive --chown=deploy:deploy ~/.ssh /home/deploy   # copia sua chave SSH, se você usa chave

# firewall: só SSH, HTTP e HTTPS
ufw allow OpenSSH
ufw allow 80,443/tcp
ufw enable
```

Se o painel da Contabo tiver firewall ativo para o VPS, libere nele também as portas 22, 80 e 443. Confirme que consegue entrar com `ssh deploy@IP_DO_VPS` antes de desativar o login do root.

## 2. Instalar o Caddy

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

## 3. Colocar os arquivos no servidor

```bash
sudo mkdir -p /var/www/juniper-financial
sudo chown deploy:deploy /var/www/juniper-financial
sudo apt install -y rsync
```

No **seu computador**, com o repositório clonado:

```bash
deploy/deploy.sh deploy@IP_DO_VPS
```

(Alternativa sem rsync: `scp index.html style.css app.js deploy@IP_DO_VPS:/var/www/juniper-financial/`.)

## 4. Configurar o Caddy com senha

No servidor, gere o hash da senha de acesso:

```bash
caddy hash-password        # digite a senha; copie o hash que aparece
```

Edite `/etc/caddy/Caddyfile` com o conteúdo de `deploy/Caddyfile.example` (troque o domínio, o usuário e o hash) e aplique:

```bash
sudo nano /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Abra `https://financeiro.seudominio.com`, informe usuário e senha e confira o cadeado. Na primeira visita o Caddy leva alguns segundos para emitir o certificado; isso exige o DNS já apontado e as portas 80/443 abertas.

## 5. Atualizar depois

Ao mudar o código, rode de novo `deploy/deploy.sh deploy@IP_DO_VPS` e recarregue a página com Ctrl+Shift+R.

## 6. Levar seus dados do artefato para o VPS

1. No artefato Claude: aba **Dados** → **Exportar JSON**.
2. No site do VPS: aba **Dados** → **Restaurar backup (JSON)** → escolha o arquivo.

Faça o mesmo em cada navegador que você for usar e exporte backups periodicamente.

## Problemas comuns

- **Certificado não emite:** confira o registro A (`dig +short financeiro.seudominio.com`), as portas 80/443 no `ufw` e no painel da Contabo, e `sudo journalctl -u caddy -n 50`.
- **Página antiga após deploy:** Ctrl+Shift+R.
- **Esqueci a senha do acesso:** gere outro hash com `caddy hash-password` e troque no Caddyfile.

## Próximo passo (opcional)

Para ter os dados guardados no servidor e iguais em todos os aparelhos, o caminho é uma API pequena (por exemplo SQLite) atrás do Caddy e uma implementação do bloco `storage` de `app.js` que use `fetch`. A interface está descrita no README.
