SQLite backend: como usar
=========================

1) Criar o banco:
   - `sqlite3 finance.db < schema.sql`

2) Contas/categorias:
   - O schema ja inclui uma conta padrao e categorias iniciais (case-insensitive).

3) Inserir lancamentos e gerar parcelas
---------------------------------------
- `transactions` guarda o lancamento pai (valor total, qtd de parcelas e modalidade).
- `installments` guarda cada parcela com data do mes correspondente.
- Modalidade:
  - `dividir`: total dividido igualmente entre as parcelas (ultima recebe ajuste de centavos).
  - `repetir`: o valor da parcela e repetido em todas; `valor_total` deve refletir o somatorio.

Receita simples (1 parcela):
```sql
BEGIN;
INSERT INTO transactions (account_id, category_id, tipo, descricao, valor_total, data_base, parcelas_total, modalidade)
VALUES (
  1,
  (SELECT id FROM categories WHERE tipo='receita' AND nome='salario'),
  'receita',
  'Salario',
  5000.00,
  '2025-01-05',
  1,
  'dividir'
);
INSERT INTO installments (transaction_id, parcela_num, valor, data_vencimento)
VALUES (last_insert_rowid(), 1, 5000.00, '2025-01-05');
COMMIT;
```

Despesa parcelada dividindo igualmente (ex.: 6x, total 6000):
```sql
BEGIN;
INSERT INTO transactions (account_id, category_id, tipo, descricao, valor_total, data_base, parcelas_total, modalidade)
VALUES (
  1,
  (SELECT id FROM categories WHERE tipo='despesa' AND nome='financiamento'),
  'despesa',
  'Notebook',
  6000.00,
  '2025-01-10',
  6,
  'dividir'
);

WITH params AS (
  SELECT last_insert_rowid() AS tx_id, 6 AS parcelas, 6000.00 AS total, '2025-01-10' AS dt
),
seq AS (
  SELECT 1 AS n
  UNION ALL
  SELECT n + 1 FROM seq WHERE n < (SELECT parcelas FROM params)
),
valores AS (
  SELECT
    (SELECT tx_id FROM params) AS transaction_id,
    n AS parcela_num,
    CASE
      WHEN n = (SELECT parcelas FROM params)
        THEN (SELECT total FROM params) - (ROUND((SELECT total FROM params)/(SELECT parcelas FROM params), 2) * ((SELECT parcelas FROM params) - 1))
      ELSE ROUND((SELECT total FROM params)/(SELECT parcelas FROM params), 2)
    END AS valor,
    date((SELECT dt FROM params), printf('+%d months', n-1)) AS data_vencimento
  FROM seq
)
INSERT INTO installments (transaction_id, parcela_num, valor, data_vencimento)
SELECT transaction_id, parcela_num, valor, data_vencimento FROM valores;
COMMIT;
```

Despesa parcelada repetindo o mesmo valor (ex.: 12x de 250):
```sql
BEGIN;
INSERT INTO transactions (account_id, category_id, tipo, descricao, valor_total, data_base, parcelas_total, modalidade)
VALUES (
  1,
  (SELECT id FROM categories WHERE tipo='despesa' AND nome='cartao pf'),
  'despesa',
  'Cartao PF (assinaturas)',
  3000.00,             -- 12 * 250
  '2025-02-05',
  12,
  'repetir'
);

WITH params AS (
  SELECT last_insert_rowid() AS tx_id, 12 AS parcelas, 250.00 AS valor_parcela, '2025-02-05' AS dt
),
seq AS (
  SELECT 1 AS n
  UNION ALL
  SELECT n + 1 FROM seq WHERE n < (SELECT parcelas FROM params)
)
INSERT INTO installments (transaction_id, parcela_num, valor, data_vencimento)
SELECT
  (SELECT tx_id FROM params),
  n,
  (SELECT valor_parcela FROM params),
  date((SELECT dt FROM params), printf('+%d months', n-1))
FROM seq;
COMMIT;
```

Aportes e resgates de investimento (afetam caixa):
```sql
BEGIN;
INSERT INTO transactions (account_id, category_id, tipo, invest_action, descricao, valor_total, data_base, parcelas_total, modalidade)
VALUES (
  1,
  (SELECT id FROM categories WHERE tipo='investimento' AND nome='investimento'),
  'investimento',
  'aporte',
  'Aporte fundo',
  1000.00,
  '2025-01-15',
  1,
  'dividir'
);
INSERT INTO installments (transaction_id, parcela_num, valor, data_vencimento)
VALUES (last_insert_rowid(), 1, 1000.00, '2025-01-15');
COMMIT;
```

4) Consultas rapidas
```sql
-- Resumo por mes (previsto e pago):
SELECT * FROM v_resumo_mensal ORDER BY mes;

-- Total por categoria no mes:
SELECT c.nome, SUM(ve.valor) AS total
FROM v_installments_expanded ve
JOIN categories c ON c.id = ve.category_id
WHERE ve.competencia = '2025-01'
GROUP BY c.nome
ORDER BY total DESC;

-- Marcar parcela como paga:
UPDATE installments SET pago = 1, pago_em = DATE('now') WHERE id = ?;
```
