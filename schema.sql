PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

-- Base de contas (opcional: use 1 conta padrao ou crie outras).
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL UNIQUE
);

INSERT OR IGNORE INTO accounts (id, nome) VALUES (1, 'Conta padrao');

-- Categorias com tipo (receita | despesa | investimento).
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL CHECK (tipo IN ('receita','despesa','investimento')),
  nome TEXT NOT NULL COLLATE NOCASE,
  UNIQUE(tipo, nome)
);

INSERT OR IGNORE INTO categories (tipo, nome) VALUES
  ('receita','salario'),
  ('receita','extra'),
  ('receita','investimento'),
  ('despesa','trabalho'),
  ('despesa','lazer'),
  ('despesa','investimento'),
  ('despesa','financiamento'),
  ('despesa','emprestimo'),
  ('despesa','cartao pj'),
  ('despesa','cartao pf');

-- Lancamento pai (total e metadados). Parcelas ficam na tabela installments.
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  tipo TEXT NOT NULL CHECK (tipo IN ('receita','despesa','investimento')),
  invest_action TEXT CHECK (invest_action IN ('aporte','resgate')),
  descricao TEXT,
  valor_total REAL NOT NULL,          -- total do lancamento (positivo)
  data_base DATE NOT NULL,            -- data da primeira parcela
  parcelas_total INTEGER NOT NULL DEFAULT 1 CHECK (parcelas_total >= 1),
  modalidade TEXT NOT NULL DEFAULT 'dividir' CHECK (modalidade IN ('dividir','repetir')),
  observacao TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (tipo <> 'investimento' AND invest_action IS NULL)
    OR (tipo = 'investimento' AND invest_action IN ('aporte','resgate'))
  )
);

-- Parcelas geradas a partir do lancamento pai.
CREATE TABLE IF NOT EXISTS installments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  parcela_num INTEGER NOT NULL CHECK (parcela_num >= 1),
  valor REAL NOT NULL,
  data_vencimento DATE NOT NULL,
  pago INTEGER NOT NULL DEFAULT 0 CHECK (pago IN (0,1)),
  pago_em DATE,
  UNIQUE(transaction_id, parcela_num)
);

-- Saldo inicial de investimentos (opcional).
CREATE TABLE IF NOT EXISTS settings (
  chave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

INSERT OR IGNORE INTO settings (chave, valor) VALUES ('invest_base', '0');

-- Views uteis para relatorios rapidos.
CREATE VIEW IF NOT EXISTS v_installments_expanded AS
SELECT
  i.id,
  i.transaction_id,
  t.tipo,
  t.invest_action,
  t.descricao,
  t.category_id,
  t.account_id,
  t.observacao,
  i.parcela_num,
  i.valor,
  i.data_vencimento,
  strftime('%Y-%m', i.data_vencimento) AS competencia,
  i.pago,
  i.pago_em,
  CASE
    WHEN t.tipo = 'receita' THEN i.valor
    WHEN t.tipo = 'investimento' AND t.invest_action = 'resgate' THEN i.valor
    ELSE -i.valor
  END AS valor_assinado
FROM installments i
JOIN transactions t ON t.id = i.transaction_id;

CREATE VIEW IF NOT EXISTS v_resumo_mensal AS
SELECT
  competencia AS mes,
  SUM(CASE WHEN tipo = 'receita' THEN valor ELSE 0 END) AS receitas,
  SUM(CASE WHEN tipo = 'despesa' THEN valor ELSE 0 END) AS despesas,
  SUM(CASE WHEN tipo = 'investimento' AND invest_action = 'aporte' THEN valor ELSE 0 END) AS aportes,
  SUM(CASE WHEN tipo = 'investimento' AND invest_action = 'resgate' THEN valor ELSE 0 END) AS resgates,
  SUM(valor_assinado) AS saldo_previsto,
  SUM(CASE WHEN pago = 1 THEN valor_assinado ELSE 0 END) AS saldo_real
FROM v_installments_expanded
GROUP BY competencia;

CREATE INDEX IF NOT EXISTS idx_installments_mes ON installments(data_vencimento);
CREATE INDEX IF NOT EXISTS idx_installments_pago ON installments(pago);
CREATE INDEX IF NOT EXISTS idx_transactions_cat ON transactions(category_id);
