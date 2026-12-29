import test from 'node:test'; import assert from 'node:assert/strict';
import {receiptHash,verifyReceipt,publicProof} from '../src/receipt.js';
const input={participantId:'p1',category:'check-in',documentText:'private note',issuedAt:'2026-12-25T00:00:00.000Z'};
test('hash is deterministic and verifiable',()=>{const h=receiptHash(input);assert.equal(h.length,64);assert.equal(verifyReceipt(input,h),true);assert.equal(verifyReceipt({...input,documentText:'changed'},h),false);});
test('public proof excludes document',()=>{const p=publicProof({hash:'abc',category:'check-in',issuedAt:input.issuedAt,issuer:'GTEST',txHash:'tx'});assert.equal(p.personalDataOnChain,false);assert.equal(JSON.stringify(p).includes('private'),false);});
