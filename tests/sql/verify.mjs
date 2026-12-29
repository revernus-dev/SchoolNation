import EmbeddedPostgres from 'embedded-postgres';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
const root = await mkdtemp(join(tmpdir(),'schoolnation-db-'));
const pg = new EmbeddedPostgres({databaseDir:join(root,'data'), user:'postgres',password:randomUUID(),
 port:Number(process.env.SCHOOLNATION_TEST_PG_PORT ?? 6543),persistent:false,postgresFlags:['-c','listen_addresses=127.0.0.1','-c','unix_socket_directories='],
 onLog:()=>{},onError:console.error});
await pg.initialise();
await pg.start();
const db=pg.getPgClient();
const second=pg.getPgClient();
const monitor=pg.getPgClient();
await Promise.all([db.connect(), second.connect(),monitor.connect()]);
try {
const sql=(s)=>db.query(s);
const q=async(s)=>(await db.query(s)).rows;
await sql(`
create role anon; create role authenticated; create role service_role;
create schema auth; grant usage on schema auth to public;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid$$;
create function auth.role() returns text language sql stable as $$select current_setting('role', true)$$;
create schema cron;
create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
`);
const dir=new URL('../../supabase/migrations/',import.meta.url);
for (const file of (await readdir(dir)).sort()) {
 let source=await readFile(new URL(file,dir),'utf8');
 source=source.replace('create extension if not exists pg_cron;', '-- pg_cron scheduling shim for disposable database test');
 await sql(source);
 console.log('migration ok:',file);
}
const uid=i=>`'00000000-0000-4000-8000-${i.toString().padStart(12,'0')}'`;
const actor=async(i)=>sql(`reset role; set request.jwt.claim.sub=${uid(i)}; set role authenticated`);
await sql(`insert into auth.users values (${uid(1)}),(${uid(2)}),(${uid(3)}),(${uid(4)});
insert into public.classes(id,name,created_by) values (${uid(101)},'test class A',${uid(1)}),(${uid(102)},'test class B',${uid(4)});
insert into public.class_features(class_id) values (${uid(101)}),(${uid(102)});
insert into public.class_members(id,class_id,user_id,role,nickname) values
(${uid(11)},${uid(101)},${uid(1)},'teacher','teacher A'),
(${uid(12)},${uid(101)},${uid(2)},'student','student A'),
(${uid(13)},${uid(101)},${uid(3)},'student','student B'),
(${uid(14)},${uid(102)},${uid(4)},'teacher','teacher B');
insert into public.accounts(class_id,member_id,balance) values
(${uid(101)},${uid(12)},100),(${uid(101)},${uid(13)},25);
insert into public.shop_products(id,class_id,name,price,stock) values
(${uid(201)},${uid(101)},'last item',20,1);
`);
async function repeat(statement){
 const claims = await q("select current_setting('request.jwt.claim.sub') as uid");
 await second.query('reset role; set role authenticated');
 await second.query("select set_config('request.jwt.claim.sub', $1, false)",[claims[0].uid]);
 await db.query('begin');
 let first, pending;
 try {
   first=await q(statement);
   pending = second.query(statement);
   pending.catch(()=>{});
   const deadline=Date.now()+2000;
   let waiting=false;
   while (!waiting && Date.now()<deadline) {
     const result=await monitor.query("select wait_event from pg_stat_activity where pid=$1", [second.processID]);
     waiting=result.rows[0]?.wait_event==='advisory';
     if (!waiting) await new Promise(r=>setTimeout(r,20));
   }
   assert.ok(waiting,'second session is blocked on the request advisory lock');
 } finally {
   await db.query('commit');
 }
 const retry=(await pending).rows;
 assert.deepEqual(first,retry);
 return first[0].response;
}
await actor(1);
await q(`select public.apply_nation_preset(${uid(101)},'full_simulation')`);
await assert.rejects(q(`select public.apply_nation_preset(${uid(102)},'economy')`),{code:'42501'});
await assert.rejects(q(`update public.national_treasury_accounts set balance=1 where class_id=${uid(101)} returning balance`),{code:'42501'});
assert.equal((await repeat(`select public.grant_reward(${uid(12)},10,'test reward','same-reward') as response`)).balance,110);
await assert.rejects(q(`select public.grant_reward(${uid(12)},11,'test reward','same-reward')`),{code:'22023'});
await actor(2);
assert.equal((await q('select * from public.classes')).length,1);
assert.equal((await q('select * from public.accounts')).length,1);
assert.equal((await repeat(`select public.purchase_product(${uid(201)},'same-purchase') as response`)).remaining_stock,0);
for (const id of [11,12,14]) {
 await assert.rejects(q(`select public.transfer_stars_in_class(${uid(101)},${uid(id)},5,'invalid-${id}')`), /같은 학급/);
}
assert.deepEqual(await repeat(`select public.transfer_stars_in_class(${uid(101)},${uid(13)},5,'same-transfer') as response`),{sender_balance:85});
await actor(1);
await q(`select public.apply_nation_preset(${uid(101)},'economy')`);
const flags=(await q('select * from public.class_features'))[0];
for (const key of ['transfers','tax','investing','writing','legislature','executive','judiciary','election','audit','press','enterprises','real_estate']) assert.equal(flags[key+'_enabled'],false,key);
await sql('reset role');
assert.deepEqual((await q('select entry_type from public.ledger_entries order by entry_type')).map(r=>r.entry_type),['purchase','reward','transfer_in','transfer_out']);
assert.equal((await q('select quantity from public.owned_items'))[0].quantity,1);
await sql(`insert into public.queued_jobs(class_id,job_type,idempotency_key,run_after,max_attempts)
 values (${uid(101)},'salary','missing-payload',now(),2),
        (${uid(101)},'statistics','stats',now(),2)`);
const processJobs = async () => (await q('select public.process_due_jobs(10) as n'))[0].n;
assert.equal(await processJobs(),2);
assert.equal(await processJobs(),0);
assert.deepEqual((await q("select status, attempts, run_after > now() as delayed from public.queued_jobs where job_type='salary'"))[0],
 {status:'failed',attempts:1,delayed:true});
assert.equal((await q("select result from public.queued_jobs where status='completed'"))[0].result.total_balance,115);
for(const expected of [1,0]){
 await sql("update public.queued_jobs set run_after=now() where job_type='salary'");
 assert.equal(await processJobs(),expected);
}
await actor(1);
const action=(n,cmd)=>`select public.manage_nation(${uid(101)},${uid(n)},'${JSON.stringify(cmd)}')`;
await q(action(301,{op:'profile',name:'학교',flag:'🌿',motto:'함께',law:'존중'}));
await q(action(302,{op:'create',branch:'audit',name:'감사원'}));
const dept=(await q('select id from public.nation_institutions'))[0].id;
const issue=action(303,{op:'issue',amount:100,reason:'start'});
await q(issue); await q(issue);
await assert.rejects(q(action(303,{op:'issue',amount:50})),{code:'22023'});
await q(action(304,{op:'allocate',dept,amount:60,reason:'work'}));
await assert.rejects(q(action(305,{op:'return',dept,amount:61,reason:'oops'})),/잔액/);
await q(action(306,{op:'return',dept,amount:10,reason:'return'}));
await q(action(307,{op:'recall',amount:5,reason:'close'}));
const office={op:'appoint',dept,member:uid(12).slice(1,-1),name:'위원',duties:'감사',start:'2026-01-01',end:'2026-12-31'};
await assert.rejects(q(action(308,{...office,member:uid(14).slice(1,-1)})),/학생/);
await q(action(309,office));
await q(action(310,{op:'end',id:(await q('select id from public.citizen_positions'))[0].id}));
assert.equal((await q('select * from public.citizen_position_history')).length,2);
await assert.rejects(q('update public.nation_institutions set budget_balance=1'),{code:'42501'});
await actor(2);
await assert.rejects(q(issue),{code:'42501'});
assert.equal((await q('select * from public.treasury_entries')).length,4);
assert.equal(Number((await q('select balance from public.national_treasury_accounts'))[0].balance),45);
assert.equal(Number((await q('select budget_balance from public.nation_institutions'))[0].budget_balance),50);
await actor(4);
assert.equal((await q('select * from public.treasury_entries')).length,0);
console.log('PASS: nation');
await actor(1);
const econ=(n,cmd)=>`select public.economy_action(${uid(101)},${uid(n)},'${JSON.stringify(cmd)}')`;
await q(`select public.apply_nation_preset(${uid(101)},'democracy')`);
await q(econ(410,{op:'policy',income:10,sales:25,interest:5,automatic:true}));
await q(econ(411,{op:'post',title:'기자',duties:'취재',amount:100}));
const job=(await q('select id from public.jobs'))[0].id;
await actor(2);
await q(econ(412,{op:'apply',job}));
await assert.rejects(q(econ(413,{op:'pay'})),{code:'42501'});
await q(econ(414,{op:'save',amount:40}));
await q(econ(415,{op:'plan',amount:20}));
await actor(3);
assert.equal((await q('select * from public.savings')).length,0);
await actor(1);
await q(econ(416,{op:'hire',job,member:uid(12).slice(1,-1)}));
const pay=econ(417,{op:'pay'});
await assert.rejects(q(pay),/국고/);
await q(action(418,{op:'issue',amount:100,reason:'급여'}));
await q(pay);await q(pay);
await assert.rejects(q(econ(419,{op:'pay'})),/이번 주/);
await sql(`reset role;update public.shop_products set stock=1`);
await actor(2);
await q("select public.purchase_product("+uid(201)+",'taxed')");
assert.equal(Number((await q('select balance from public.accounts'))[0].balance),97);
assert.equal(Number((await q('select principal from public.savings'))[0].principal),60);
assert.equal(Number((await q('select balance from public.national_treasury_accounts'))[0].balance),57);
await q(econ(420,{op:'withdraw',amount:60}));
await assert.rejects(q(econ(421,{op:'withdraw',amount:1})),/부족/);
assert.equal(Number((await q(`select sum(total) as n from public.fiscal_totals(${uid(101)})`))[0].n),57);
await assert.rejects(q('select public.run_weekly()'),{code:'42501'});
await sql("reset role; update public.economy_policy set paid=null; select public.run_weekly('2026-12-24')");
const auto=async()=> (await q('select paid,failure from public.economy_policy'))[0];
assert.equal((await auto()).failure,null);
await sql("select public.run_weekly('2026-12-25')");
assert.ok((await auto()).failure);
await actor(1);
await q(action(422,{op:'issue',amount:100,reason:'weekend'}));
await sql("reset role; select public.run_weekly('2026-12-26'); select public.run_weekly('2026-12-27')");
assert.ok((await auto()).paid);
assert.equal((await auto()).failure,null);
assert.equal((await q("select * from public.treasury_entries where kind='salary'")).length,2);
console.log('PASS: weekday skip, Friday failure, Saturday retry, Sunday deduplication');
console.log('PASS: job, payroll rollback, tax, banking, totals');
console.log('PASS: statistics and retry limits');
console.log('PASS: retries purchase/reward/transfer, last stock, ledger, class boundaries, treasury, preset downgrade');
} finally {
 await Promise.all([db.end(),second.end(),monitor.end()]);
 await pg.stop();
}
