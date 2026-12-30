# Modo servidor: dados na VPS e acesso pela Juniper

O backend (`finserver/`) serve a mesma tela, guarda os dados em SQLite e expõe um servidor MCP
em `/mcp`. Sem ele, o app continua funcionando como antes (navegador ou artefato Claude).

**Nenhuma porta pública.** O acesso é pelo Tailscale, como o da Juniper. O guia
[DEPLOY-CONTABO.md](DEPLOY-CONTABO.md) (site estático com Caddy) é o modo antigo e não se aplica
aqui: não publique este backend em 80/443.

## Subir ao lado da Juniper

```bash
mkdir -p secrets && openssl rand -hex 24 > secrets/ui_password && openssl rand -hex 32 > secrets/mcp_token
```

```bash
sudo chown 1000:1000 secrets/* && sudo chmod 400 secrets/*
```

```bash
TAILSCALE_IP=$(tailscale ip -4) FIN_ALLOWED_HOSTS="financial,$(tailscale ip -4)" docker compose up -d --build
```

A tela fica em `http://<ip-do-tailscale>:8770`; o navegador pede a senha de `secrets/ui_password`
(qualquer nome de usuário). A rede `juniper-prod_default` precisa existir (suba a Juniper antes).

## Ligar a Juniper

1. Copie o token para a pasta de certificados da Juniper (a `certs/` que o contêiner monta):
   `sudo cp secrets/mcp_token <juniper>/certs/financial-mcp-token`. Ele precisa ser legível pelo
   usuário do contêiner do cérebro (o `UID` usado no build, por padrão 1000).
2. No `config.yaml` da Juniper:

```yaml
mcp:
  services:
    finance:
      url: http://financial:8000/mcp
      token_file: ~/.juniper/certs/financial-mcp-token
      tools:
        month_summary: read
        list_transactions: read
        budget_status: read
        pending_bills: read
        add_transaction: write
        set_paid: write
        set_budget: write
        delete_transaction: destructive
```

Toda escrita pede confirmação na conversa, mesmo com `agent.confirm_actions` desligada.

## Trazer os dados que você já tem

No app atual (navegador ou artefato): aba **Dados** → **Exportar JSON**. No servidor: aba **Dados**
→ **Restaurar backup (JSON)**. A restauração junta por id e pode ser repetida sem duplicar.

## Backup

```bash
docker compose exec financial python -m finserver export /data/backup.json
```

```bash
docker compose cp financial:/data/backup.json ./backup-financeiro.json
```

O arquivo está no formato de backup do app (schema 1) e volta com
`python -m finserver import <arquivo>`. Guarde-o fora da VPS e cifrado: ele tem todos os dados.
O backup da Juniper **não** inclui este banco.

## Variáveis

| Variável | Padrão | O que é |
|---|---|---|
| `FIN_DB` | `data/financial.db` | arquivo SQLite |
| `FIN_HOST` / `FIN_PORT` | `127.0.0.1` / `8000` | onde escutar |
| `FIN_ALLOWED_HOSTS` | `localhost,127.0.0.1` | nomes aceitos no cabeçalho `Host` |
| `FIN_UI_PASSWORD_FILE` ou `FIN_UI_PASSWORD` | obrigatória | senha da tela (16+ caracteres) |
| `FIN_MCP_TOKEN_FILE` ou `FIN_MCP_TOKEN` | obrigatória | token do MCP (16+ caracteres) |
| `TZ` | a do sistema (Docker: `America/Sao_Paulo`) | decide o que é "hoje" |
