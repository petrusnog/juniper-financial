# juniper-financial

Controle financeiro pessoal (MVP): receitas e despesas por mês, gastos fixos recorrentes com marcação de pago, metas mensais por categoria e **exportação/importação completa da base**. Visual alinhado ao tema padrão do [juniper-work](https://github.com/petrusnog/juniper-work) (verdes pastel sobre fundo escuro, marca `> juniper-financial_` com cursor piscando).

JS puro, sem build e sem dependências: `index.html`, `style.css`, `app.js`.

## Deploy

Guia passo a passo para um VPS Contabo (Caddy + HTTPS + senha): [docs/DEPLOY-CONTABO.md](docs/DEPLOY-CONTABO.md).

## Modo servidor e integração com a Juniper

Um backend opcional em Python (`finserver/`) guarda os dados em SQLite, serve a mesma tela e expõe
um servidor MCP, por onde a [Juniper](https://github.com/petrusnog/juniper) consulta e lança.
Guia: [docs/SERVIDOR.md](docs/SERVIDOR.md). Testes:

```bash
python3 -m venv .venv && .venv/bin/pip install -e ".[dev]" && .venv/bin/pytest
```

## Rodar localmente

```bash
python3 -m http.server 8080   # depois abra http://127.0.0.1:8080
```

Também funciona abrindo `index.html` direto no navegador. Sem o banco do artefato Claude, os dados ficam no `localStorage` do navegador (chave `fin-v1`), então **exporte backups com frequência** (aba Dados).

## Funcionalidades

- **Mês:** KPIs (receitas, despesas, saldo, a pagar/a receber), novo lançamento, tabela do mês, gastos por categoria com meta editável (amarelo a 80%, vermelho acima da meta).
- **Parcelas:** cadastre uma compra parcelada (descrição, cartão, categoria, valor total ou da parcela, nº de parcelas, parcela inicial e data) e o sistema gera um lançamento por mês, de uma vez. Centavos que sobram na divisão vão para a 1ª parcela. Cada parcela aparece na aba Mês como `n/N` e pode ser marcada como paga, ter o valor ajustado ou a categoria trocada. Dá para editar o parcelamento inteiro (descrição, cartão, categoria, valor, nº de parcelas, data): as parcelas pagas são mantidas (só título e categoria mudam) e as não pagas são recalculadas, criadas ou removidas. Excluir o parcelamento remove só as parcelas não pagas.
- **Categorias:** além das padrão, cadastre categorias próprias de despesa e receita (1 a 30 caracteres: letras, números, espaço, hífen e sublinhado). Elas aparecem nos formulários, nas metas e na importação de extrato. Renomear atualiza em cascata os lançamentos, fixos e a meta que usam o nome; excluir não altera lançamentos já feitos. As categorias padrão não podem ser renomeadas. Na aba Mês, a categoria de cada lançamento pode ser trocada pela lista na própria linha.
- **Fixos:** cadastro de despesas/receitas recorrentes (descrição, valor, categoria, dia). O lançamento do mês é criado ao abrir o mês, uma vez por fixo e por mês (id determinístico `r_<fixo>_<AAAA-MM>`). Cada um pode ser marcado como pago/recebido, ter o valor ajustado só naquele mês ou ser excluído só naquele mês. Dá para editar o título, a categoria e o valor de um fixo na aba Fixos (tipo e dia não mudam); por padrão a edição também ajusta os lançamentos já gerados que não foram pagos, do mês atual em diante.
- **Dados:** importar extrato bancário (CSV ou OFX, com mapeamento de colunas, prévia e sem duplicar ao reimportar), exportar JSON (base completa), exportar CSV (lançamentos, abre em planilha), copiar JSON e importar backup JSON (mescla por id, nada é apagado).

## Formato do backup (schema 1)

```json
{
  "app": "juniper-financial",
  "schema": 1,
  "exportedAt": "2026-12-23T12:00:00.000Z",
  "transactions": [
    { "id": "…", "type": "expense|income", "amount": 180000, "category": "Moradia",
      "desc": "Aluguel", "date": "2026-12-05",
      "recId": "…", "ym": "2026-12", "paid": false, "skipped": false }
  ],
  "budgets":   [ { "category": "Mercado", "value": 120000 } ],
  "recurring": [ { "id": "…", "type": "expense", "amount": 180000, "day": 5,
                   "category": "Moradia", "desc": "Aluguel", "start": "2026-12" } ],
  "categories": [ { "id": "…", "type": "expense|income", "name": "Pets" } ],
  "installments": [ { "id": "…", "desc": "Notebook", "card": "Nubank", "category": "Outros",
                      "n": 12, "start": 1, "amount": 8333, "extra": 4, "first": "2026-12-15" } ]
}
```

Valores em **centavos** (inteiros). `recId`, `ym`, `paid` e `skipped` só aparecem em lançamentos gerados por fixos, e `planId`, `parcel` e `parcels` nos de parcelamentos (`installments`: `amount` é a parcela base em centavos e `extra`, os centavos que sobram, somados à 1ª parcela); `skipped: true` marca um lançamento de fixo excluído naquele mês (para não ser gerado de novo). O CSV tem as colunas `data,tipo,categoria,descricao,valor,status,fixo_id,parcela`.

## Migrar para outro backend (ex.: VPC)

Todo acesso a dados passa pelo bloco `storage` de `app.js`, com a interface:
`watch(cb)`, `add`, `put`, `update`, `remove`, `setBudget`, `addRec`, `removeRec`, `addCat`, `updateCat`, `removeCat`, `updateRec`, `putPlan`, `updatePlan`, `removePlan`, `restore`. `cb(transactions, budgets, recurring, categories, installments, fresh)` é chamado a cada mudança. Para usar uma API própria, implemente essa interface com `fetch` e retorne-a no lugar de `localStore()`. Para levar os dados, exporte o JSON e importe no novo backend com `restore`.

## Hospedagem como artefato Claude

O mesmo código roda como artefato Claude com as capacidades `db`, `user` e `downloads` declaradas; nesse caso os dados ficam na área privada do usuário no banco do artefato e a exportação usa o salvamento de arquivos da plataforma.
