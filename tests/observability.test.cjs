'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { auditEvent, eventFor, readiness } = require('../server/observability.cjs');
test('audit does not accept arbitrary event names or identifying values', () => {
  const rows = [];
  auditEvent('auth_verify',401,x=>rows.push(JSON.parse(x)),()=>0);
  auditEvent('secret-phone',401,x=>rows.push(x),()=>0);
  assert.deepEqual(rows,[{type:'gebi.security',event:'auth_verify',status:401,at:'1970-01-01T00:00:00.000Z'}]);
  assert.equal(eventFor('POST','/v1/webhooks/payment',201),'payment_ingest');
  assert.equal(eventFor('POST','/unknown',429),'rate_limited');
  assert.equal(eventFor('GET','/unrecognized',200),null);
});
test('audit sink failure is isolated',()=>assert.doesNotThrow(()=>auditEvent('auth_verify',401,()=>{throw Error('sink');})));
test('readiness detects stale queued notifications without exposing identifiers',()=>{
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE notification_outbox(state TEXT,created INTEGER)');
    const now=1000000;
    assert.equal(readiness(db,{pushConfigured:true},now).ok,true);
    db.prepare('INSERT INTO notification_outbox VALUES(?,?)').run('submitted',now-900000);
    assert.equal(readiness(db,{pushConfigured:true},now).ok,true);
    db.prepare('INSERT INTO notification_outbox VALUES(?,?)').run('queued',now-300000);
    const r=readiness(db,{pushConfigured:true},now);
    assert.equal(r.ok,false); assert.equal(r.pending,2); assert.equal(r.oldestQueuedSeconds,300);
    assert.equal(readiness(db,{pushConfigured:false},now).ok,false);
  } finally {db.close();}
});
