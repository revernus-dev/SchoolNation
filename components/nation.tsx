"use client";
import { useState, useEffect, useRef, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { InstitutionBranch } from "@/lib/nation-types";
const branches: Record<InstitutionBranch, string> = {
  executive: "행정부",
  legislature: "입법부",
  judiciary: "사법부",
  audit: "감사원",
  election: "선거관리위원회",
  press: "언론",
  custom: "기타",
};
const kinds: Record<string, string> = {
  salary: "주급",
  income: "소득세",
  sales: "소비세",
  interest: "이자",
  issue: "화폐 발행",
  recall: "화폐 회수",
  allocate: "예산 배정",
  return: "예산 반납",
};
const key = "schoolnation-country-v1";
type Job = {
  id: string;
  title: string;
  duties: string;
  wage: number;
  worker?: string;
  closed?: boolean;
};
type Bank = { member: string; principal: number; installment: number };
type Policy = {
  income: number;
  sales: number;
  interest: number;
  automatic: boolean;
  paid?: string;
  failure?: string;
};
type Economy = {
  jobs: Job[];
  apps: { job: string; member: string }[];
  banks: Bank[];
  policy: Policy;
  flags?: {
    jobs_enabled: boolean;
    tax_enabled: boolean;
    economy_enabled: boolean;
  };
  totals?: { kind: string; total: number }[];
  cash?: number;
};
const initial: Economy = {
  jobs: [],
  apps: [],
  banks: [],
  policy: { income: 0, sales: 0, interest: 0, automatic: false },
};
function monday() {
  const day = new Date(date());
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}
export function demoTax(price: number) {
  const s: State = JSON.parse(localStorage.getItem(key) ?? "null") ?? empty;
  const rate = s.ec?.policy.sales ?? 0;
  const amount = Math.floor((price * rate) / (100 + rate));
  if (!amount) return;
  s.balance += amount;
  s.entries.unshift({
    request_id: crypto.randomUUID(),
    amount,
    balance: s.balance,
    kind: "sales",
    reason: "상점 소비세",
    created_at: new Date().toISOString(),
  });
  localStorage.setItem(key, JSON.stringify(s));
}
function simulate(
  state: State,
  c: Record<string, string>,
  id: string,
  props: Props,
) {
  const s = structuredClone(state),
    ec = (s.ec ??= structuredClone(initial));
  const p = ec.policy,
    n = Number(c.amount),
    m = props.me!,
    job = ec.jobs.find((j) => j.id === c.job);
  const bank = ec.banks.find((b) => b.member === m) ?? {
    member: m,
    principal: 0,
    installment: 0,
  };
  if (!ec.banks.includes(bank)) ec.banks.push(bank);
  let delta = 0;
  const post = (kind: string, amount: number) => {
    if (!amount) return;
    s.balance += amount;
    if (s.balance < 0)
      throw Error("국고가 부족해요. 화폐를 먼저 발행해 주세요.");
    s.entries.unshift({
      request_id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
      amount,
      balance: s.balance,
      kind,
      reason: kinds[kind],
    });
  };
  switch (c.op) {
    case "post":
      ec.jobs.push({ id, title: c.title, duties: c.duties, wage: n });
      break;
    case "apply":
      ec.apps.push({ job: c.job, member: m });
      break;
    case "hire":
      job!.worker = c.member;
      break;
    case "close":
      job!.closed = true;
      break;
    case "policy":
      Object.assign(p, {
        income: +c.income,
        sales: +c.sales,
        interest: +c.interest,
        automatic: false,
      });
      break;
    case "save":
    case "withdraw":
      delta = c.op === "save" ? -n : n;
      if (bank.principal < delta || (props.cash ?? 0) + delta < 0)
        throw Error("잔액이 부족해요.");
      bank.principal -= delta;
      break;
    case "plan":
      bank.installment = n;
      break;
    case "pay": {
      if (p.paid === monday()) throw Error("이번 주 정산을 마쳤어요.");
      const gross = props.flags?.jobs_enabled
        ? ec.jobs.reduce(
            (a, j) => a + (!j.closed && j.worker === m ? j.wage : 0),
            0,
          )
        : 0;
      const tax = props.flags?.tax_enabled
          ? Math.floor((gross * p.income) / 100)
          : 0,
        earn = Math.floor((bank.principal * p.interest) / 100);
      post("salary", -gross);
      post("income", tax);
      post("interest", -earn);
      delta = gross - tax + earn;
      if ((props.cash ?? 0) + delta >= bank.installment) {
        bank.principal += bank.installment;
        delta -= bank.installment;
      }
      p.paid = monday();
      break;
    }
  }
  localStorage.setItem(key, JSON.stringify(s));
  if (delta)
    props.adjust?.(
      m,
      delta,
      c.op === "pay" ? "주간 정산" : delta > 0 ? "예금 출금" : "예금 입금",
    );
  return s;
}
type State = {
  ec?: Economy;
  profile: {
    nation_name: string;
    flag_code: string;
    motto: string;
    constitution: string;
  } | null;
  offices: {
    id: string;
    name: string;
    branch: InstitutionBranch;
    budget_balance: number;
  }[];
  posts: {
    id: string;
    institution_id: string;
    member_id: string;
    title: string;
    duties: string;
    term_start: string;
    term_end: string | null;
    is_active: boolean;
  }[];
  balance: number;
  entries: {
    request_id: string;
    created_at: string;
    kind: string;
    institution?: string;
    reason: string;
    amount: number;
    balance: number;
  }[];
};
type Props = {
  cash?: number;
  flags?: Economy["flags"];
  adjust?: (id: string, n: number, label: string) => void;
  refresh?: () => void;
  client?: SupabaseClient;
  cid?: string;
  teacher: boolean;
  me?: string;
  currency: string;
  name: string;
  people: { id: string; nickname: string }[];
};
const empty: State = {
  profile: null,
  offices: [],
  posts: [],
  balance: 0,
  entries: [],
};
function date() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(
    new Date(),
  );
}
async function read(client?: SupabaseClient, cid?: string): Promise<State> {
  if (!client) return JSON.parse(localStorage.getItem(key) ?? "null") ?? empty;
  const rows = await Promise.all(
    [
      "nation_profiles",
      "nation_institutions",
      "citizen_positions",
      "national_treasury_accounts",
      "treasury_entries",
      "jobs",
      "applications",
      "savings",
      "economy_policy",
      "class_features",
      "accounts",
    ].map((table) => {
      const q = client.from(table).select("*").eq("class_id", cid!);
      if (table === "treasury_entries")
        return q.order("created_at", { ascending: false }).limit(30);
      if (table === "nation_institutions")
        return q.eq("is_active", true).order("created_at");
      return q;
    }),
  );
  const [p, o, r, t, e, j, a, b, pol, f, acc] = rows.map(({ data, error }) => {
    if (error) throw error;
    return data ?? [];
  });
  const { data: totals, error } = await client.rpc("fiscal_totals", {
    target_class: cid,
  });
  if (error) throw error;
  return {
    ec: {
      jobs: j,
      apps: a,
      banks: b,
      policy: pol[0] ?? initial.policy,
      flags: f[0],
      cash: acc[0]?.balance,
      totals,
    },
    profile: p[0] ?? null,
    offices: o,
    posts: r,
    balance: t[0]?.balance ?? 0,
    entries: e,
  };
}
function demo(state: State, c: Record<string, string>, id: string) {
  const s = structuredClone(state),
    o = s.offices.find((v) => v.id === c.dept);
  switch (c.op) {
    case "profile":
      s.profile = {
        nation_name: c.name,
        flag_code: c.flag,
        motto: c.motto,
        constitution: c.law,
      };
      break;
    case "create":
      s.offices.push({
        id,
        name: c.name,
        branch: c.branch as InstitutionBranch,
        budget_balance: 0,
      });
      break;
    case "rename":
      if (o) o.name = c.name;
      break;
    case "appoint":
      s.posts.push({
        id,
        institution_id: c.dept,
        member_id: c.member,
        title: c.name,
        duties: c.duties,
        term_start: c.start,
        term_end: c.end,
        is_active: true,
      });
      break;
    case "end":
      s.posts.find((v) => v.id === c.id)!.is_active = false;
      break;
    default: {
      const amount =
        Number(c.amount) * (["allocate", "recall"].includes(c.op) ? -1 : 1);
      if (s.balance + amount < 0 || (o && o.budget_balance < amount))
        throw Error("잔액이 부족해요.");
      s.balance += amount;
      if (o) o.budget_balance -= amount;
      s.entries.unshift({
        request_id: id,
        created_at: new Date().toISOString(),
        kind: c.op,
        institution: o?.name,
        amount,
        balance: s.balance,
        reason: c.reason,
      });
    }
  }
  localStorage.setItem(key, JSON.stringify(s));
  return s;
}
export default function Nation(props: Props) {
  const { client, cid, teacher, me, currency, name, people } = props;
  const [state, set] = useState<State>(),
    [tab, change] = useState(0),
    [msg, say] = useState(""),
    [busy, lock] = useState(false),
    [kind, choose] = useState("issue"),
    [reload, retry] = useState(0);
  const pending = useRef(new Map<string, string>()),
    sending = useRef(false);
  useEffect(() => {
    let live = true;
    read(client, cid)
      .then((s) => {
        if (live) set(s);
      })
      .catch(() => {
        if (live) say("자료를 불러오지 못했어요.");
      });
    return () => {
      live = false;
    };
  }, [client, cid, reload]);
  if (!state)
    return (
      <p>
        {msg || "우리 나라를 불러오는 중…"}{" "}
        {msg && <button onClick={() => retry(reload + 1)}>다시 시도</button>}
      </p>
    );
  const { profile: p, offices, posts, balance, entries } = state;
  const ec = state.ec ?? initial,
    policy = ec.policy,
    bank = ec.banks.find((b) => b.member === me);
  const flags = ec.flags ??
    props.flags ?? {
      jobs_enabled: true,
      tax_enabled: false,
      economy_enabled: true,
    };
  const amount = (
    <input name="amount" type="number" min="1" max="1000000" required />
  );
  const sum = (k: string) =>
    ec.totals
      ? Number(ec.totals.find((t) => t.kind === k)?.total ?? 0)
      : entries.reduce((n, r) => n + (r.kind === k ? r.amount : 0), 0);
  const revenue = sum("income") + sum("sales"),
    expense =
      -sum("salary") - sum("interest") - sum("allocate") - sum("return");
  const today = date(),
    money = (n: number) => n.toLocaleString("ko-KR") + " " + currency;
  const status = (r: State["posts"][number]) =>
    !r.is_active || (r.term_end && r.term_end < today)
      ? "종료"
      : r.term_start > today
        ? "예정"
        : "재임";
  const person = (id: string) =>
    people.find((v) => v.id === id)?.nickname ?? "이전 구성원";
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending.current || !state) return;
    const form = e.currentTarget;
    const c: Record<string, string> = { op: form.dataset.op! };
    new FormData(form).forEach((v, k) => (c[k] = String(v).trim()));
    const economic = [
      "post",
      "apply",
      "hire",
      "close",
      "pay",
      "policy",
      "save",
      "withdraw",
      "plan",
    ].includes(c.op);
    if (!teacher && !["apply", "save", "withdraw", "plan"].includes(c.op))
      return;
    if (c.op === "pay" && !window.confirm("이번 주 정산을 실행할까요?")) return;
    if (Object.values(c).includes(""))
      return say("빈칸에 내용을 입력해 주세요.");
    if (c.start > c.end) return say("종료일은 시작일 이후로 정해 주세요.");
    const scope = JSON.stringify(c),
      id = pending.current.get(scope) ?? crypto.randomUUID();
    pending.current.set(scope, id);
    sending.current = true;
    lock(true);
    say("");
    try {
      if (client) {
        const { error } = await client.rpc(
          economic ? "economy_action" : "manage_nation",
          {
            target_class: cid,
            request_id: id,
            cmd: c,
          },
        );
        if (error) throw error;
      } else set(economic ? simulate(state, c, id, props) : demo(state, c, id));
      pending.current.delete(scope);
      if (["create", "appoint", "money"].includes(form.dataset.op!))
        form.reset();
      if (client) {
        try {
          set(await read(client, cid));
        } catch {
          set(undefined);
          say("저장됐지만 다시 조회하지 못했어요.");
          return;
        }
      }
      if (client && ["save", "withdraw", "pay"].includes(c.op))
        props.refresh?.();
      say("저장했어요.");
    } catch (err) {
      say((err as Error).message || "저장하지 못했어요.");
    } finally {
      sending.current = false;
      lock(false);
    }
  }
  const selectDept = (
    <label>
      담당 기관
      <select name="dept" required>
        {offices.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
  const my = posts.filter((r) => r.member_id === me && status(r) === "재임");
  return (
    <div className="nation">
      <header>
        <small>
          {teacher ? "국가 운영실" : person(me ?? "") + " · 시민 포털"}
        </small>
        <h2>
          {p?.flag_code === "KR-EDU" ? "🌱" : (p?.flag_code ?? "🌱")}{" "}
          {p?.nation_name ?? name}
        </h2>
        <p>{p?.motto ?? "우리 반의 약속과 역할을 함께 정해요."}</p>
        <strong>
          국고 {money(balance)}　·　기관 {offices.length}곳
        </strong>
      </header>
      {!teacher && (
        <article>
          <b>내 직책</b>
          {my.length
            ? my.map((r) => (
                <p key={r.id}>
                  {offices.find((o) => o.id === r.institution_id)?.name} ·{" "}
                  {r.title} — {r.duties}
                </p>
              ))
            : "　현재 맡은 직책이 없어요."}
        </article>
      )}
      <nav aria-label="학급국가 메뉴">
        {[
          "헌법",
          "국가기관",
          "시민과 직책",
          "국고",
          ...(flags.economy_enabled
            ? ["직업센터", "은행과 정산"]
            : ["경제 중지", "은행 중지"]),
          "결산",
        ].map((v, i) => (
          <button
            type="button"
            key={v}
            aria-pressed={tab === i}
            disabled={busy || (!flags.economy_enabled && (i === 4 || i === 5))}
            onClick={() => {
              change(i);
              say("");
            }}
          >
            {v}
          </button>
        ))}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            set(undefined);
            say("");
            retry(reload + 1);
          }}
        >
          새로고침
        </button>
      </nav>
      <div role="status">{msg}</div>
      <fieldset disabled={busy} key={tab}>
        {tab === 4 && (
          <>
            <h3>직업센터</h3>
            {!flags.jobs_enabled ? (
              <p>직업 기능이 꺼져 있어요.</p>
            ) : (
              <>
                {teacher && (
                  <form data-op="post" onSubmit={submit}>
                    <label>
                      직업 이름
                      <input name="title" required maxLength={60} />
                    </label>
                    <label>
                      하는 일<input name="duties" required maxLength={240} />
                    </label>
                    <label>
                      주급 ({currency}){amount}
                    </label>
                    <button>모집 시작</button>
                  </form>
                )}
                {!ec.jobs.length && <p>모집 중인 직업이 없어요.</p>}
                {ec.jobs.map((j) => (
                  <article key={j.id}>
                    <b>
                      {j.title} · 매주 {money(j.wage)}
                    </b>
                    <p>{j.duties}</p>
                    {j.closed ? (
                      "종료"
                    ) : j.worker ? (
                      person(j.worker) + " 근무 중"
                    ) : teacher ? (
                      <>
                        지원자 {ec.apps.filter((a) => a.job === j.id).length}명
                        {ec.apps
                          .filter((a) => a.job === j.id)
                          .map((a) => (
                            <form
                              key={a.member}
                              data-op="hire"
                              onSubmit={submit}
                            >
                              <input type="hidden" name="job" value={j.id} />
                              <input
                                type="hidden"
                                name="member"
                                value={a.member}
                              />
                              <button>{person(a.member)} 채용</button>
                            </form>
                          ))}
                      </>
                    ) : ec.apps.some(
                        (a) => a.job === j.id && a.member === me,
                      ) ? (
                      "지원 완료"
                    ) : (
                      <form data-op="apply" onSubmit={submit}>
                        <input type="hidden" name="job" value={j.id} />
                        <button>지원하기</button>
                      </form>
                    )}
                    {teacher && !j.closed && (
                      <form data-op="close" onSubmit={submit}>
                        <input type="hidden" name="job" value={j.id} />
                        <button>{j.worker ? "근무 종료" : "공고 닫기"}</button>
                      </form>
                    )}
                  </article>
                ))}
              </>
            )}
          </>
        )}
        {tab === 5 && (
          <>
            <article>
              <h3>이번 주 정산 · {monday()} 시작</h3>
              <p>
                소득세 {flags.tax_enabled ? policy.income : 0}% · 소비세{" "}
                {flags.tax_enabled ? policy.sales : 0}% (판매가 포함) · 주 이자{" "}
                {policy.interest}%
              </p>
              {!flags.tax_enabled && (
                <p>
                  세금이 꺼져 있어요.{" "}
                  {client
                    ? "민주학급 이상 프리셋에서"
                    : "학급 설정에서 세금을 켜면"}{" "}
                  저장된 세율이 적용돼요.
                </p>
              )}
              <p>
                {policy.paid === monday() ? "정산 완료" : "정산 전"} ·{" "}
                {policy.automatic
                  ? "금요일 오후 8시 자동 정산 (한국 시각)"
                  : "수동 정산"}
              </p>
              {policy.failure}
            </article>
            {teacher ? (
              <>
                <form data-op="policy" onSubmit={submit}>
                  <label>
                    소득세 (%)
                    <input
                      type="number"
                      name="income"
                      min="0"
                      max="50"
                      defaultValue={policy.income}
                      required
                    />
                  </label>
                  <label>
                    소비세 (%)
                    <input
                      type="number"
                      name="sales"
                      min="0"
                      max="50"
                      defaultValue={policy.sales}
                      required
                    />
                  </label>
                  <label>
                    주 이자율 (%)
                    <input
                      type="number"
                      name="interest"
                      min="0"
                      max="10"
                      defaultValue={policy.interest}
                      required
                    />
                  </label>
                  <label>
                    지급 방식
                    <select
                      name="automatic"
                      defaultValue={String(policy.automatic)}
                    >
                      <option value="false">수동</option>
                      {client && <option value="true">매주 금요일 자동</option>}
                    </select>
                  </label>
                  <button>정산 설정 저장</button>
                </form>
                <form data-op="pay" onSubmit={submit}>
                  <p>
                    현재 근무 중인 학생에게 주급과 예금 이자를 지급해요. 한 주에
                    한 번만 가능해요.
                  </p>
                  <button disabled={policy.paid === monday()}>
                    이번 주 정산하기
                  </button>
                </form>
              </>
            ) : (
              <>
                <article>
                  <h3>내 지갑 {money(ec.cash ?? props.cash ?? 0)}</h3>예금{" "}
                  {money(bank?.principal ?? 0)} · 매주 적금{" "}
                  {money(bank?.installment ?? 0)}
                  <p>
                    정산 전 예금에 이자를 계산해 지갑으로 지급해요. 소수점
                    이하는 버려요. 적금은 정산 후 잔액이 충분할 때만 예금으로
                    옮겨요.
                  </p>
                </article>
                <form data-op="save" onSubmit={submit}>
                  <label>
                    예금 거래
                    <select name="op">
                      <option value="save">입금</option>
                      <option value="withdraw">출금</option>
                    </select>
                  </label>
                  <label>금액{amount}</label>
                  <button>거래하기</button>
                </form>
                <form data-op="plan" onSubmit={submit}>
                  <label>
                    매주 적금액 (0은 해지)
                    <input
                      name="amount"
                      type="number"
                      min="0"
                      max="1000000"
                      required
                      defaultValue={bank?.installment ?? 0}
                    />
                  </label>
                  <button>적금 설정</button>
                </form>
              </>
            )}
          </>
        )}
        {tab === 6 && (
          <article>
            <h3>누적 결산</h3>
            <p>
              세입 {money(revenue)} · 세출 {money(expense)} · 차액{" "}
              {money(revenue - expense)}
            </p>
            <dl className="totals">
              {Object.entries(kinds).map(([k, label]) => (
                <div key={k}>
                  <dt>{label}</dt>
                  <dd>{money(sum(k))}</dd>
                </div>
              ))}
            </dl>
            <p>
              화폐 발행·회수는 세입과 세출에서 제외해요. 예산 반납은 세출에서
              차감해요.
            </p>
            <b>
              국고 잔액 {money(balance)} · 기관 보유액{" "}
              {money(offices.reduce((a, o) => a + Number(o.budget_balance), 0))}
            </b>
          </article>
        )}
        {tab === 0 && (
          <>
            <article>
              <h3>우리 나라 헌법</h3>
              <p style={{ whiteSpace: "pre-wrap" }}>
                {p?.constitution ?? "아직 정한 조항이 없어요."}
              </p>
            </article>
            {teacher && (
              <form data-op="profile" onSubmit={submit}>
                <h3>국가 설정</h3>
                <label>
                  국명
                  <input
                    name="name"
                    required
                    maxLength={80}
                    defaultValue={p?.nation_name ?? name}
                  />
                </label>
                <label>
                  국기 기호
                  <input
                    name="flag"
                    required
                    maxLength={32}
                    defaultValue={
                      p?.flag_code === "KR-EDU" ? "🌱" : (p?.flag_code ?? "🌱")
                    }
                  />
                </label>
                <label>
                  표어
                  <input
                    name="motto"
                    required
                    maxLength={120}
                    defaultValue={p?.motto}
                  />
                </label>
                <label>
                  헌법 조항
                  <textarea
                    name="law"
                    rows={5}
                    required
                    maxLength={5000}
                    defaultValue={p?.constitution}
                  />
                </label>
                <button>국가 설정 저장</button>
              </form>
            )}
          </>
        )}
        {tab === 1 && (
          <>
            {!offices.length && <p>등록된 기관이 없어요.</p>}
            {offices.map((o) => (
              <article key={o.id}>
                <b>{o.name}</b> · {branches[o.branch]} · 예산{" "}
                {money(o.budget_balance)}
                {teacher && (
                  <details>
                    <summary>이름 변경</summary>
                    <form data-op="rename" onSubmit={submit}>
                      <input type="hidden" name="dept" value={o.id} />
                      <label>
                        새 이름
                        <input
                          name="name"
                          defaultValue={o.name}
                          maxLength={80}
                          required
                        />
                      </label>
                      <button>변경</button>
                    </form>
                  </details>
                )}
              </article>
            ))}
            {teacher && (
              <form data-op="create" onSubmit={submit}>
                <label>
                  기관 이름
                  <input name="name" maxLength={80} required />
                </label>
                <label>
                  분류
                  <select name="branch">
                    {Object.entries(branches).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <button>기관 추가</button>
              </form>
            )}
          </>
        )}
        {tab === 2 && (
          <>
            <article>
              <h3>시민 {people.length}명</h3>
              {people.map((v) => v.nickname).join(" · ")}
            </article>
            {posts.map((r) => (
              <article key={r.id}>
                <b>
                  {person(r.member_id)} · {r.title}
                </b>{" "}
                ({status(r)})
                <p>
                  {offices.find((o) => o.id === r.institution_id)?.name} ·{" "}
                  {r.duties}
                </p>
                {r.term_start} ~ {r.term_end ?? "기한 없음"}
                {teacher && status(r) !== "종료" && (
                  <form data-op="end" onSubmit={submit}>
                    <input type="hidden" name="id" value={r.id} />
                    <button>임기 종료</button>
                  </form>
                )}
              </article>
            ))}
            {teacher &&
              (offices.length && people.length ? (
                <form data-op="appoint" onSubmit={submit}>
                  {selectDept}
                  <label>
                    시민
                    <select name="member">
                      {people.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.nickname}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    직책
                    <input name="name" required maxLength={60} />
                  </label>
                  <label>
                    할 일<input name="duties" required maxLength={240} />
                  </label>
                  <label>
                    시작일
                    <input
                      type="date"
                      required
                      name="start"
                      defaultValue={today}
                    />
                  </label>
                  <label>
                    종료일
                    <input type="date" required name="end" />
                  </label>
                  <button>임명하기</button>
                </form>
              ) : (
                <p>기관과 학생을 먼저 등록해 주세요.</p>
              ))}
          </>
        )}
        {tab === 3 && (
          <>
            {teacher && (
              <form data-op="money" onSubmit={submit}>
                <label>
                  거래 종류
                  <select
                    name="op"
                    value={kind}
                    onChange={(e) => choose(e.target.value)}
                  >
                    {Object.entries(kinds).map(([k, v]) => (
                      <option
                        key={k}
                        value={k}
                        disabled={
                          !offices.length && ["allocate", "return"].includes(k)
                        }
                      >
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                {["allocate", "return"].includes(kind) && selectDept}
                <label>
                  금액 ({currency})
                  <input
                    name="amount"
                    required
                    type="number"
                    min={1}
                    max={1000000}
                  />
                </label>
                <label>
                  공개 사유
                  <input name="reason" required maxLength={160} />
                </label>
                <button>{kinds[kind]} 기록</button>
              </form>
            )}
            <h3>최근 국고 거래 · 최대 30건</h3>
            {!entries.length && <p>아직 거래가 없어요.</p>}
            {entries.slice(0, 30).map((v) => (
              <article key={v.request_id}>
                <b>
                  {kinds[v.kind]} {v.institution} · {v.amount > 0 ? "+" : ""}
                  {money(v.amount)}
                </b>
                <p>{v.reason}</p>
                {new Date(v.created_at).toLocaleString("ko-KR")} · 잔액{" "}
                {money(v.balance)}
              </article>
            ))}
          </>
        )}
      </fieldset>
    </div>
  );
}
