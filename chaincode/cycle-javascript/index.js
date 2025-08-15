'use strict';
const { Contract } = require('fabric-contract-api');

const STAGES = ['RECEBIMENTO', 'LAVAGEM', 'DESINFECCAO', 'ESTERILIZACAO', 'ARMAZENAMENTO'];
const ALLOWED = {
  RECEBIMENTO:    ['LAVAGEM'],
  LAVAGEM:        ['DESINFECCAO'],
  DESINFECCAO:    ['ESTERILIZACAO'],
  ESTERILIZACAO:  ['ARMAZENAMENTO'],
  ARMAZENAMENTO:  [], // terminal
};

function ensureStage(s) {
  if (!STAGES.includes(s)) throw new Error(`Stage inválido: ${s}`);
}

function tsToISOString(ts) {
  // ts: { seconds: Long, nanos: number }
  const ms = Number(ts.seconds) * 1000 + Math.floor(ts.nanos / 1e6);
  return new Date(ms).toISOString();
}

class CycleContract extends Contract {
  async InitLedger(ctx) { /* opcional */ }

  async CreateCycle(ctx, id, batchId, instrumentId, stage) {
    ensureStage(stage);
    const exists = await ctx.stub.getState(id);
    if (exists && exists.length) throw new Error(`Cycle ${id} already exists`);

    const txId = ctx.stub.getTxID();
    const ts = tsToISOString(ctx.stub.getTxTimestamp());
    const operatorId = ctx.clientIdentity.getID();   // identidade X.509
    const mspId = ctx.clientIdentity.getMSPID?.() || 'unknown';

    const cycle = {
      id,
      batchId: batchId || null,
      instrumentId,
      stage,
      history: [
        { stage, timestamp: ts, operatorId, mspId, txId }
      ],
      docType: 'cycle'
    };

    // grava principal
    await ctx.stub.putState(id, Buffer.from(JSON.stringify(cycle)));

    // índices opcionais
    if (batchId && batchId.trim()) {
      const idxBatch = ctx.stub.createCompositeKey('cycle~batch', [batchId, id]);
      await ctx.stub.putState(idxBatch, Buffer.from('\u0000'));
    }
    if (instrumentId && instrumentId.trim()) {
      const idxInstr = ctx.stub.createCompositeKey('cycle~instrument', [instrumentId, id]);
      await ctx.stub.putState(idxInstr, Buffer.from('\u0000'));
    }
    return JSON.stringify(cycle);
  }

  async GetCycleById(ctx, id) {
    const buf = await ctx.stub.getState(id);
    if (!buf || !buf.length) throw new Error(`Cycle ${id} not found`);
    return buf.toString();
  }

  async GetTxHistory(ctx, id) {
    // histórico real do ledger (imutável, nível de transação)
    const it = await ctx.stub.getHistoryForKey(id);
    const out = [];
    for await (const r of it) {
      const ts = tsToISOString(r.timestamp);
      out.push({
        txId: r.txId,
        isDelete: r.isDelete,
        timestamp: ts,
        value: r.value && r.value.length ? JSON.parse(r.value.toString()) : null
      });
    }
    return JSON.stringify(out);
  }

  async UpdateCycleStage(ctx, id, nextStage) {
    ensureStage(nextStage);
    const buf = await ctx.stub.getState(id);
    if (!buf || !buf.length) throw new Error(`Cycle ${id} not found`);
    const c = JSON.parse(buf.toString());

    // valida transição
    const allowed = ALLOWED[c.stage] || [];
    if (!allowed.includes(nextStage)) {
      throw new Error(`Transição inválida: ${c.stage} → ${nextStage}. Permitidas: ${allowed.join(', ') || '(nenhuma)'}`);
    }

    const txId = ctx.stub.getTxID();
    const ts = tsToISOString(ctx.stub.getTxTimestamp());
    const operatorId = ctx.clientIdentity.getID();
    const mspId = ctx.clientIdentity.getMSPID?.() || 'unknown';

    c.stage = nextStage;
    c.history.push({ stage: nextStage, timestamp: ts, operatorId, mspId, txId });

    await ctx.stub.putState(id, Buffer.from(JSON.stringify(c)));
    return JSON.stringify(c);
  }

  async ListCyclesByBatch(ctx, batchId) {
    const it = await ctx.stub.getStateByPartialCompositeKey('cycle~batch', [batchId]);
    const out = [];
    for await (const kv of it) {
      const { attributes } = ctx.stub.splitCompositeKey(kv.key);
      const id = attributes[1]; // ['batchId', 'id'] porque usamos 'cycle~batch', [batchId,id]
      const doc = await ctx.stub.getState(id);
      if (doc && doc.length) out.push(JSON.parse(doc.toString()));
    }
    return JSON.stringify(out);
  }

  async ListCyclesByInstrument(ctx, instrumentId) {
    const it = await ctx.stub.getStateByPartialCompositeKey('cycle~instrument', [instrumentId]);
    const out = [];
    for await (const kv of it) {
      const { attributes } = ctx.stub.splitCompositeKey(kv.key);
      const id = attributes[1]; // ['instrumentId', 'id']
      const doc = await ctx.stub.getState(id);
      if (doc && doc.length) out.push(JSON.parse(doc.toString()));
    }
    return JSON.stringify(out);
  }
}

module.exports.contracts = [CycleContract];
