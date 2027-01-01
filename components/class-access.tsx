"use client";
import { Wordmark, Campus } from "./school-visuals";
import Nation from "./nation";

import { createClient, type Session } from "@supabase/supabase-js";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { NATION_PRESETS, type NationPresetKey } from "@/lib/nation-types";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const supabase = url && key ? createClient(url, key) : null;

type Membership = {
  id: string;
  class_id: string;
  role: "teacher" | "student";
  classes: { name: string; currency_name: string } | null;
};

type ClassData = {
  classId: string;
  userId: string;
  revision: number;
  roster: { id: string; nickname: string; role: string }[];
  accounts: { id: string; member_id: string; balance: number }[];
  ledger: { id: string; account_id: string; amount: number; reason: string }[];
  products: { id: string; name: string; price: number; stock: number | null }[];
  preset: NationPresetKey | null;
  nationReady: boolean;
  shopEnabled: boolean;
  transfersEnabled: boolean;
};

function formatError(raw?: string) {
  if (!raw) return "요청을 완료하지 못했어요.";
  if (raw.includes("초대") && /만료|이미 사용/.test(raw)) {
    return `${raw} 담임 선생님께 새 초대 링크를 요청해 주세요.`;
  }
  return raw;
}

// Supabase may return errors in the fragment or query. Never display URL text.
function loginError(address: URL) {
  const fragment = new URLSearchParams(address.hash.slice(1));
  const sources = [fragment, address.searchParams];
  const keys = ["error", "error_code", "error_description"];
  if (!sources.some(source => keys.some(key => source.has(key)))) return "";
  const expired = sources.some(source =>
    source.get("error_code") === "otp_expired" ||
    /expired|already used/i.test(source.get("error_description") ?? "")
  );
  return expired
    ? "이미 사용했거나 만료된 링크예요. 메일을 처음 열었던 브라우저에서 학급 입장 페이지를 확인해 주세요. 로그인이 안 되어 있으면 새 링크를 요청해 주세요."
    : "로그인 링크를 확인할 수 없어요. 가장 최근에 받은 메일의 링크를 한 번만 열어 주세요.";
}

const views = ["학급국가", "구성원", "상점", "거래 내역"] as const;

export default function ClassAccess() {
  const [view, setView] = useState<typeof views[number]>("학급국가");
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(!supabase);
  const [waitingForMail, setWaitingForMail] = useState(false);
  const [mailLimited, setMailLimited] = useState(false);
  const checkLogin = useRef<(() => Promise<void>) | null>(null);
  const [invite, setInvite] = useState("");
  const [membershipData, setMembershipData] = useState<{ userId: string; rows: Membership[] } | null>(null);
  const [selected, setSelected] = useState("");
  const [classData, setClassData] = useState<ClassData | null>(null);
  const [message, setMessage] = useState("");
  const [inviteLink, setInviteLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const authUserRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const pendingKeysRef = useRef<Record<string, string>>({});

  const userId = session?.user.id;
  const memberships = membershipData?.userId === userId ? membershipData?.rows ?? [] : [];
  const active = memberships.find((item) => item.class_id === selected);
  const currencyName = active?.classes?.currency_name ?? "별";
  const ownBalance =
    classData?.accounts.find((account) => account.member_id === active?.id)?.balance ?? 0;

  function getRequestKey(scope: string) {
    if (!pendingKeysRef.current[scope]) {
      pendingKeysRef.current[scope] = crypto.randomUUID();
    }
    return pendingKeysRef.current[scope];
  }

  function clearRequestKey(scope: string) {
    delete pendingKeysRef.current[scope];
  }

  useEffect(() => {
    const address = new URL(window.location.href);
    const params = address.searchParams;
    // Client URL is unavailable during the static HTML render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInvite(params.get("invite") ?? "");
    const authError = loginError(address);

    if (!supabase) return;
    const auth = supabase.auth;
    let activeEffect = true;
    let version = 0;

    function syncSession(nextSession: Session | null) {
      if (!activeEffect) return;
      version++;
      const nextUserId = nextSession?.user.id ?? null;
      if (authUserRef.current !== nextUserId) {
        authUserRef.current = nextUserId;
        pendingKeysRef.current = {};
        setWaitingForMail(false);
        setMailLimited(false);
        setMessage("");
        setSelected("");
        setView("학급국가");
        setInviteLink("");
      }
      setSession(nextSession);
      setReady(true);
    }

    const { data: { subscription } } = auth.onAuthStateChange((event, nextSession) => {
      if (!activeEffect) return;
      syncSession(nextSession);
      if (event === "INITIAL_SESSION" && authError) {
        // Let the SDK finish processing the callback before cleaning the URL.
        const clean = new URL(window.location.href);
        for (const key of ["error", "error_code", "error_description"]) clean.searchParams.delete(key);
        clean.hash = "";
        window.history.replaceState(window.history.state, "", clean);
        if (!nextSession) setMessage(authError);
      }
    });

    // A mail app may open another tab while the original tab is suspended.
    async function checkSession(manual = false) {
      if (document.visibilityState !== "visible" || authUserRef.current) return;
      const atStart = version;
      try {
        const { data, error } = await auth.getSession();
        if (!activeEffect || version !== atStart) return;
        if (error) throw error;
        if (data.session) syncSession(data.session);
        else if (manual) setMessage("이 브라우저에는 아직 로그인 정보가 없어요. 메일에서 처음 열린 탭에 ‘로그아웃’이 보이면 그 탭에서 계속 이용해 주세요.");
      } catch {
        if (activeEffect && manual && version === atStart) setMessage("로그인 상태를 확인하지 못했어요. 인터넷 연결을 확인해 주세요.");
      }
    }
    const onReturn = () => checkSession();
    checkLogin.current = () => checkSession(true);
    window.addEventListener("pageshow", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      activeEffect = false;
      checkLogin.current = null;
      window.removeEventListener("pageshow", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
      subscription.unsubscribe();
    };
  }, []);

  async function refreshMemberships(id: string, isCurrent = () => true, preferred = "") {
    if (!supabase) return;
    const { data, error } = await supabase
      .from("class_members")
      .select("id, class_id, role, classes(name, currency_name)")
      .eq("user_id", id)
      .eq("is_active", true)
      .order("created_at")
      .returns<Membership[]>();
    if (error) throw error;
    if (!isCurrent() || authUserRef.current !== id) return;
    setMembershipData({ userId: id, rows: data });
    setSelected((current) =>
      data.find((item) => item.class_id === (preferred || current))?.class_id ??
      data[0]?.class_id ??
      ""
    );
  }

  useEffect(() => {
    if (!userId) return;
    let current = true;
    refreshMemberships(userId, () => current).catch((error) => {
      if (current) setMessage(error.message);
    });
    return () => {
      current = false;
    };
  }, [userId]);

  useEffect(() => {
    if (!supabase || !userId || !selected) return;
    const client = supabase;
    let current = true;

    async function readClass() {
      const [roster, accounts, ledger, products, features, profile] = await Promise.all([
        client.from("class_members").select("id, nickname, role").eq("class_id", selected).eq("is_active", true).order("nickname"),
        client.from("accounts").select("id, member_id, balance").eq("class_id", selected),
        client.from("ledger_entries").select("id, account_id, amount, reason").eq("class_id", selected)
          .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(20),
        client.from("shop_products").select("id, name, price, stock").eq("class_id", selected)
          .eq("is_active", true).order("name"),
        client.from("class_features").select("shop_enabled, transfers_enabled").eq("class_id", selected).maybeSingle(),
        client.from("nation_profiles").select("preset_key").eq("class_id", selected).maybeSingle(),
      ]);
      if (!current) return;
      const error = roster.error ?? accounts.error ?? ledger.error ?? products.error ?? features.error;
      if (error) {
        setMessage(error.message);
        return;
      }
      setClassData({
        classId: selected,
        userId: userId!,
        revision,
        roster: roster.data ?? [],
        accounts: accounts.data ?? [],
        ledger: ledger.data ?? [],
        products: products.data ?? [],
        preset: (profile.data?.preset_key as NationPresetKey | undefined) ?? null,
        nationReady: !profile.error,
        shopEnabled: features.data?.shop_enabled ?? false,
        transfersEnabled: !profile.error && !!features.data?.transfers_enabled,
      });
    }

    void readClass();
    return () => {
      current = false;
    };
  }, [selected, userId, revision]);

  async function run(action: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(formatError((error as { message?: string })?.message));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function sendLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email")).trim();
    void run(async () => {
      const redirectUrl = new URL(window.location.pathname, window.location.origin);
      if (invite) redirectUrl.searchParams.set("invite", invite);
      const { error } = await supabase!.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: redirectUrl.toString() },
      });
      if (authUserRef.current) return;
      if (error?.code === "over_email_send_rate_limit") {
        setMailLimited(true);
        return;
      }
      if (error?.status === 429) {
        setMessage("요청이 너무 많아 메일을 보내지 못했어요. 잠시 후에 다시 시도해 주세요.");
        return;
      }
      if (error) throw error;
      setWaitingForMail(true);
    });
  }

  function submitClass(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void run(async () => {
      const { data, error } = invite
        ? await supabase!.rpc("join_class_by_invite", {
            invite_token: invite,
            student_nickname: fields.get("nickname"),
          })
        : await supabase!.rpc("create_class", {
            class_name: fields.get("name"),
            class_currency: fields.get("currency"),
          });
      if (error) throw error;
      form.reset();
      if (invite) {
        const address = new URL(window.location.href);
        address.searchParams.delete("invite");
        window.history.replaceState(null, "", address);
        setInvite("");
      }
      await refreshMemberships(userId!, undefined, data as string);
      setView("학급국가");
      setMessage("학급 공간이 준비됐어요.");
    });
  }

  function createInvite() {
    void run(async () => {
      const { data, error } = await supabase!.rpc("create_student_invite", { target_class: selected });
      if (error) throw error;
      const address = new URL(window.location.pathname, window.location.origin);
      if (authUserRef.current !== userId) return;
      address.searchParams.set("invite", data as string);
      setInviteLink(address.href);
      setMessage("7일 동안 1회 사용할 수 있는 초대 링크를 만들었어요.");
    });
  }

  function applyPreset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const preset = new FormData(event.currentTarget).get("preset") as NationPresetKey;
    if (!Object.hasOwn(NATION_PRESETS, preset)) return;
    if (!window.confirm("운영 방식에 맞춰 기능 설정을 바꿀까요? 기존 기록은 그대로 남아요.")) return;
    void run(async () => {
      const { error } = await supabase!.rpc("apply_nation_preset", {
        target_class: selected,
        preset,
      });
      if (error) throw error;
      setRevision((value) => value + 1);
      setMessage(`운영 방식을 ${NATION_PRESETS[preset].label}(으)로 바꿨어요.`);
    });
  }

  function addProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const stock = String(fields.get("stock") ?? "").trim();
    void run(async () => {
      const { error } = await supabase!.from("shop_products").insert({
        class_id: selected,
        name: String(fields.get("name")).trim(),
        price: Number(fields.get("price")),
        stock: stock ? Number(stock) : null,
      });
      if (error) throw error;
      form.reset();
      setRevision((value) => value + 1);
      setMessage("상점 상품을 등록했어요.");
    });
  }

  function rewardStudent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const member = String(fields.get("member"));
    const amount = Number(fields.get("amount"));
    const reason = String(fields.get("reason")).trim();
    const scope = `reward:${selected}:${member}:${amount}:${reason}`;
    const requestKey = getRequestKey(scope);
    void run(async () => {
      const { error } = await supabase!.rpc("grant_reward", {
        target_member: member,
        reward_amount: amount,
        reward_reason: reason,
        request_key: requestKey,
      });
      if (error) throw error;
      clearRequestKey(scope);
      form.reset();
      setRevision((value) => value + 1);
      setMessage("학생에게 보상을 지급했어요.");
    });
  }

  function transferStudent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const recipient = String(fields.get("recipient"));
    const amount = Number(fields.get("amount"));
    const scope = `transfer:${selected}:${recipient}:${amount}`;
    const requestKey = getRequestKey(scope);
    void run(async () => {
      const { error } = await supabase!.rpc("transfer_stars_in_class", {
        target_class: selected,
        target_member: recipient,
        transfer_amount: amount,
        request_key: requestKey,
      });
      if (error) throw error;
      clearRequestKey(scope);
      form.reset();
      setRevision((value) => value + 1);
      setMessage("송금을 완료했어요.");
    });
  }

  function buyProduct(product: ClassData["products"][number]) {
    if (!window.confirm(`${product.name}을(를) 구매할까요?`)) return;
    const scope = `purchase:${selected}:${product.id}`;
    const requestKey = getRequestKey(scope);
    void run(async () => {
      const { error } = await supabase!.rpc("purchase_product", {
        target_product: product.id,
        request_key: requestKey,
      });
      if (error) throw error;
      clearRequestKey(scope);
      setRevision((value) => value + 1);
      setMessage("상품을 구매했어요.");
    });
  }

  return (
    <main className={session ? "class-access" : "class-access login"}>
      <header className="access-top">
        <a href="../"><Wordmark /></a>
        <a href="../">체험판으로 돌아가기</a>
      </header>
      {!session && <div className="login-cover"><Campus /></div>}
      <h1>{active?.classes?.name ?? (session ? "로그인 완료" : "우리 반 입장")}</h1>
      {!supabase ? (
        <p>학급 서비스 연결을 준비 중이에요.</p>
      ) : !ready ? (
        <p>로그인 상태 확인 중…</p>
      ) : !session && (waitingForMail || mailLimited) ? (
        <section className="login-form" aria-label="인증 메일 안내">
          {mailLimited ? (
            <>
              <h2 role="status">메일 발송 한도에 도달했어요</h2>
              <p>이번에는 새 메일이 발송되지 않았어요. 이미 로그인한 탭이 없다면 마지막 발송에서 한 시간 정도 지난 후 다시 시도해 주세요.</p>
            </>
          ) : (
            <>
              <h2 role="status">로그인 링크를 보냈어요</h2>
              <p>가장 최근에 받은 메일의 링크를 한 번만 열어 주세요. 로그인한 탭에서 학급 만들기나 참여를 계속해 주세요.</p>
            </>
          )}
          <button className="primary-button" disabled={busy} onClick={() => void checkLogin.current?.()}>
            이 브라우저의 로그인 상태 확인
          </button>
          <button className="subtle-button" disabled={busy} onClick={() => {
            setWaitingForMail(false);
            setMailLimited(false);
            setMessage("");
          }}>이메일 다시 입력</button>
        </section>
      ) : !session ? (
        <form className="login-form" onSubmit={sendLogin}>
          <h2>{invite ? "초대받은 학생 로그인" : "이메일 로그인"}</h2>
          <p>메일 링크는 한 번만 쓸 수 있어요. iPhone에서는 새 메일의 링크를 복사해 이 Safari 탭의 주소창에서 열어 주세요.</p>
          <label>
            이메일
            <input name="email" placeholder="name@example.com" type="email" autoComplete="email" required />
          </label>
          <button className="primary-button" disabled={busy}>
            로그인 링크 보내기
          </button>
        </form>
      ) : (
        <>
          <div className="session-row">
            <span>{session.user.email}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const { error } = await supabase.auth.signOut();
                  if (error) throw error;
                })
              }
            >
              로그아웃
            </button>
          </div>
          {!active && membershipData?.userId === userId && !invite && (
            <p>교사는 아래에서 새 학급을 만들 수 있어요. 학생은 선생님이 보낸 학급 초대 링크를 이 브라우저에서 열어 주세요.</p>
          )}
          <details className="create-class" key={invite || active?.id || "empty"} open={!!invite || !active}>
            <summary>{invite ? "초대받은 학급에 참여" : "교사로 새 학급 만들기"}</summary>
            <form key={invite ? "join" : "create"} onSubmit={submitClass}>
              {invite ? (
                <label>
                  닉네임
                  <input name="nickname" maxLength={32} required />
                </label>
              ) : (
                <>
                  <label>
                    학급 이름
                    <input name="name" maxLength={80} required />
                  </label>
                  <label>
                    화폐 이름
                    <input name="currency" maxLength={16} defaultValue="별" required />
                  </label>
                </>
              )}
              <button className="primary-button" disabled={busy}>
                {invite ? "참여하기" : "학급 만들기"}
              </button>
            </form>
          </details>
          {active && (
            <section key={active.id}>
              <div className="class-switcher">
                <label>
                  내 학급
                  <select
                    value={selected}
                    disabled={busy}
                    onChange={(event) => {
                      setInviteLink("");
                      setMessage("");
                      setClassData(null);
                      setSelected(event.target.value);
                      setView("학급국가");
                    }}
                  >
                    {memberships.map((item) => (
                      <option key={item.class_id} value={item.class_id}>
                        {item.classes?.name} · {item.role === "teacher" ? "교사" : "학생"}
                      </option>
                    ))}
                  </select>
                </label>
                {active.role === "teacher" && (
                  <>
                    <button type="button" className="primary-button" disabled={busy} onClick={createInvite}>
                      학생 초대 링크 만들기
                    </button>
                    {inviteLink && (
                      <label>
                        7일 동안 한 번 사용할 수 있는 초대 링크
                        <input readOnly value={inviteLink} onFocus={(event) => event.target.select()} />
                      </label>
                    )}
                  </>
                )}
              </div>
              {classData?.classId === selected && classData.userId === userId && classData.revision === revision && (
                <>
                  <nav className="views" aria-label="학급 메뉴">
                    {views.map(label => (
                      <button key={label} type="button" aria-pressed={view === label}
                        onClick={() => setView(label)}>{label}</button>
                    ))}
                  </nav>
                  <div hidden={view !== "학급국가"}>
                    {classData.nationReady && active.role === "teacher" && (
                      <details className="preset">
                        <summary>우리 반 운영 방식</summary>
                        <form key={selected + ":" + classData.preset} onSubmit={applyPreset}>
                          <p>현재 사용할 수 있는 상점과 송금 설정이 바뀌어요. 선거와 기관 활동은 아직 준비 중이에요.</p>
                          <label>
                            운영 방식
                            <select name="preset" defaultValue={classData.preset ?? ""} required>
                              <option value="" disabled>운영 방식 선택</option>
                              {Object.entries(NATION_PRESETS).map(([value, info]) => (
                                <option value={value} key={value}>{info.label}</option>
                              ))}
                            </select>
                          </label>
                          <button className="primary-button" disabled={busy}>적용하기</button>
                        </form>
                      </details>
                    )}
                    {classData.nationReady ? <Nation refresh={()=>setRevision(v=>v+1)} key={selected+userId} client={supabase} cid={selected} name={active.classes?.name??"우리 반"} currency={currencyName} me={active.id} teacher={active.role==="teacher"} people={classData.roster.filter(m=>m.role==="student")}/> : <p>학급국가 데이터에 연결할 수 없어요. 기존 학급 기능은 계속 사용할 수 있어요.</p>}
                  </div>
                  <div className="class-panel" hidden={view !== "구성원"}>
                    <h2>학급 구성원 · {classData.roster.length}명</h2>
                    <ul>
                      {classData.roster.map((member) => {
                        const account = classData.accounts.find((item) => item.member_id === member.id);
                        return (
                          <li key={member.id}>
                            <span>{member.nickname}</span>
                            {account && <strong>{account.balance.toLocaleString("ko-KR")} {currencyName}</strong>}
                          </li>
                        );
                      })}
                    </ul>
                    {active.role === "teacher" && classData.roster.some((member) => member.role === "student") && (
                      <form onSubmit={rewardStudent}>
                        <h2>학생 보상 지급</h2>
                        <label>
                          학생
                          <select name="member" required defaultValue="">
                            <option value="" disabled>
                              학생 선택
                            </option>
                            {classData.roster
                              .filter((member) => member.role === "student")
                              .map((member) => (
                                <option key={member.id} value={member.id}>
                                  {member.nickname}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          금액
                          <input name="amount" type="number" min={1} max={1_000_000} step={1} required />
                        </label>
                        <label>
                          사유
                          <input name="reason" maxLength={240} required />
                        </label>
                        <button className="primary-button" disabled={busy}>
                          지급하기
                        </button>
                      </form>
                    )}
                    {active.role === "student" && classData.transfersEnabled && (
                      <form onSubmit={transferStudent}>
                        <h2>학생 간 송금</h2>
                        <label>
                          받는 학생
                          <select name="recipient" required defaultValue="">
                            <option value="" disabled>
                              학생 선택
                            </option>
                            {classData.roster
                              .filter((member) => member.role === "student" && member.id !== active.id)
                              .map((member) => (
                                <option key={member.id} value={member.id}>
                                  {member.nickname}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          금액
                          <input name="amount" type="number" min={1} max={1_000_000} step={1} required />
                        </label>
                        <button className="primary-button" disabled={busy}>
                          송금하기
                        </button>
                      </form>
                    )}
                  </div>
                  <div className="class-panel" hidden={view !== "상점"}>
                    <h2>학급 상점</h2>
                    {!classData.shopEnabled && <p>이 학급의 상점이 꺼져 있어요.</p>}
                    {active.role === "teacher" && (
                      <form onSubmit={addProduct}>
                        <label>
                          상품 이름
                          <input name="name" maxLength={80} required />
                        </label>
                        <label>
                          가격
                          <input name="price" type="number" min={1} max={1_000_000} step={1} required />
                        </label>
                        <label>
                          재고 (비워 두면 무제한)
                          <input name="stock" type="number" min={0} max={1_000_000} step={1} />
                        </label>
                        <button className="primary-button" disabled={busy}>
                          상품 등록
                        </button>
                      </form>
                    )}
                    {classData.products.length ? (
                      <ul>
                        {classData.products.map((product) => (
                          <li key={product.id}>
                            <span>{product.name} · {product.price.toLocaleString("ko-KR")} {currencyName} ·{" "}
                            {product.stock === null ? "재고 무제한" : `재고 ${product.stock}개`}</span>
                            {active.role === "student" && (
                              <button
                                type="button"
                                className="subtle-button"
                                disabled={
                                  busy ||
                                  !classData.shopEnabled ||
                                  product.stock === 0 ||
                                  ownBalance < product.price
                                }
                                onClick={() => buyProduct(product)}
                              >
                                구매하기
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>등록된 상품이 없어요.</p>
                    )}
                  </div>
                  <div className="class-panel" hidden={view !== "거래 내역"}>
                    <h2>최근 거래</h2>
                    {classData.ledger.length ? (
                      <ul>
                        {classData.ledger.map((entry) => {
                          const account = classData.accounts.find((item) => item.id === entry.account_id);
                          const owner = classData.roster.find((item) => item.id === account?.member_id);
                          return (
                            <li key={entry.id}>
                              <span>{owner && <>{owner.nickname} · </>}
                              {entry.reason}</span>
                              <strong className={entry.amount < 0 ? "negative" : "positive"}>{entry.amount > 0 ? "+" : ""}
                              {entry.amount.toLocaleString("ko-KR")} {currencyName}</strong>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p>아직 거래 기록이 없어요.</p>
                    )}
                  </div>
                </>
              )}
            </section>
          )}
        </>
      )}
      <p role="status">{message}</p>
    </main>
  );
}
