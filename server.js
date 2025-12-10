const fs = require('fs');
const path = require('path');
const express = require('express');
const sqlite3 = require('sqlite3').verbose();

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'finance.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');
const PORT = process.env.PORT || 3001;

function connectDb() {
  return new sqlite3.Database(DB_PATH);
}

function initDb() {
  const db = connectDb();
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf-8');
  db.exec(schema);
  return db;
}

// Helpers para promessas
function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({ id: this.lastID, changes: this.changes });
    });
  });
}

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, function (err, rows) {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, function (err, row) {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

function addMonths(dateStr, monthsToAdd) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1 + monthsToAdd, d);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function calcularParcelas(total, parcelas) {
  const valorParcela = Number((total / parcelas).toFixed(2));
  const diferenca = Number((total - valorParcela * parcelas).toFixed(2));
  return { valorParcela, diferenca };
}

async function upsertCategoria(db, tipo, nome) {
  const found = await get(
    db,
    `SELECT id FROM categories WHERE tipo = ? AND LOWER(nome) = LOWER(?)`,
    [tipo, nome]
  );
  if (found) return found.id;
  const res = await run(
    db,
    `INSERT INTO categories (tipo, nome) VALUES (?, ?)`,
    [tipo, nome]
  );
  return res.id;
}

async function criarTransaction(db, payload) {
  const {
    accountId = 1,
    tipo,
    investAction = null,
    descricao = '',
    categoriaNome,
    valorTotal,
    dataBase,
    parcelasTotal = 1,
    modalidade = 'dividir',
    observacao = ''
  } = payload;

  const categoryId = await upsertCategoria(db, tipo === 'investimento' ? 'investimento' : tipo, categoriaNome || 'geral');

  const insertTx = await run(
    db,
    `INSERT INTO transactions (account_id, category_id, tipo, invest_action, descricao, valor_total, data_base, parcelas_total, modalidade, observacao)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [accountId, categoryId, tipo, investAction, descricao, valorTotal, dataBase, parcelasTotal, modalidade, observacao]
  );

  const txId = insertTx.id;
  const { valorParcela, diferenca } = calcularParcelas(valorTotal, parcelasTotal);

  for (let i = 0; i < parcelasTotal; i++) {
    const valorAjustado = i === parcelasTotal - 1 ? valorParcela + diferenca : valorParcela;
    const dataVenc = addMonths(dataBase, i);
    await run(
      db,
      `INSERT INTO installments (transaction_id, parcela_num, valor, data_vencimento)
       VALUES (?, ?, ?, ?)`,
      [txId, i + 1, valorAjustado, dataVenc]
    );
  }

  return txId;
}

async function rebuildInstallments(db, txId, novoValorTotal, novaDataBase) {
  const tx = await get(db, `SELECT * FROM transactions WHERE id = ?`, [txId]);
  if (!tx) throw new Error('Transacao nao encontrada');

  // Recalcular mantendo numero de parcelas e modalidade.
  const parcelas = tx.parcelas_total || 1;
  const dataBase = novaDataBase || tx.data_base;
  const valorTotal = novoValorTotal !== undefined ? novoValorTotal : tx.valor_total;

  await run(db, `DELETE FROM installments WHERE transaction_id = ?`, [txId]);

  const { valorParcela, diferenca } = calcularParcelas(valorTotal, parcelas);
  for (let i = 0; i < parcelas; i++) {
    const valorAjustado = i === parcelas - 1 ? valorParcela + diferenca : valorParcela;
    const dataVenc = addMonths(dataBase, i);
    await run(
      db,
      `INSERT INTO installments (transaction_id, parcela_num, valor, data_vencimento)
       VALUES (?, ?, ?, ?)`,
      [txId, i + 1, valorAjustado, dataVenc]
    );
  }

  await run(
    db,
    `UPDATE transactions SET valor_total = ?, data_base = ? WHERE id = ?`,
    [valorTotal, dataBase, txId]
  );
}

const db = initDb();
const app = express();
app.use(express.json());

app.get('/health', (req, res) => res.json({ ok: true }));

app.get('/api/categories', async (req, res) => {
  try {
    const rows = await all(db, `SELECT id, tipo, nome FROM categories ORDER BY tipo, nome`);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'erro_listar_categorias' });
  }
});

app.post('/api/transactions', async (req, res) => {
  try {
    const {
      accountId = 1,
      tipo,
      investAction = null,
      descricao = '',
      categoria,
      valorTotal,
      dataBase,
      parcelasTotal = 1,
      modalidade = 'dividir',
      observacao = ''
    } = req.body;

    if (!tipo || !valorTotal || !dataBase) {
      return res.status(400).json({ error: 'tipo_valor_data_obrigatorios' });
    }

    const txId = await criarTransaction(db, {
      accountId,
      tipo,
      investAction,
      descricao,
      categoriaNome: categoria,
      valorTotal,
      dataBase,
      parcelasTotal,
      modalidade,
      observacao
    });

    const parcelas = await all(
      db,
      `SELECT * FROM installments WHERE transaction_id = ? ORDER BY parcela_num`,
      [txId]
    );

    res.json({ transactionId: txId, parcelas });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'erro_criar_transacao' });
  }
});

app.get('/api/installments', async (req, res) => {
  try {
    const { mes } = req.query; // YYYY-MM
    const where = [];
    const params = [];
    if (mes) {
      where.push(`strftime('%Y-%m', i.data_vencimento) = ?`);
      params.push(mes);
    }
    const sql = `
      SELECT i.*, t.tipo, t.invest_action, t.descricao, t.observacao, c.nome AS categoria_nome, t.category_id
      FROM installments i
      JOIN transactions t ON t.id = i.transaction_id
      JOIN categories c ON c.id = t.category_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY i.data_vencimento
    `;
    const rows = await all(db, sql, params);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'erro_listar_parcelas' });
  }
});

app.get('/api/resumo', async (req, res) => {
  try {
    const { mes } = req.query;
    let sql = `SELECT * FROM v_resumo_mensal`;
    const params = [];
    if (mes) {
      sql += ` WHERE mes = ?`;
      params.push(mes);
    }
    const rows = await all(db, sql, params);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'erro_resumo' });
  }
});

app.patch('/api/installments/:id/pago', async (req, res) => {
  try {
    const { id } = req.params;
    const { pago } = req.body; // boolean
    const pagoVal = pago ? 1 : 0;
    const pagoEm = pago ? new Date().toISOString().slice(0, 10) : null;
    await run(db, `UPDATE installments SET pago = ?, pago_em = ? WHERE id = ?`, [pagoVal, pagoEm, id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'erro_marcar_pago' });
  }
});

app.put('/api/transactions/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { valorTotal, dataBase } = req.body;
    await rebuildInstallments(db, id, valorTotal, dataBase);
    const parcelas = await all(
      db,
      `SELECT * FROM installments WHERE transaction_id = ? ORDER BY parcela_num`,
      [id]
    );
    res.json({ ok: true, parcelas });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'erro_editar_transacao' });
  }
});

app.delete('/api/transactions/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await run(db, `DELETE FROM transactions WHERE id = ?`, [id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'erro_deletar_transacao' });
  }
});

app.listen(PORT, () => {
  console.log(`API rodando em http://localhost:${PORT}`);
});
