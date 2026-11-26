"use client";

import { createClient, type Session } from "@supabase/supabase-js";
import { useEffect, useState, type FormEvent } from "react";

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
  roster: { id: string; nickname: string; role: string }[];
  accounts: { id: string; member_id: string; balance: number }[];
  ledger: { id: string; account_id: string; amount: number; reason: string }[];
  products: { id: string; name: string; price: number; stock: number | null }[];
  shopEnabled: boolean;
};

export default function ClassAccess() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [invite, setInvite] = useState("");
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [selected, setSelected] = useState("");
  const [classData, setClassData] = useState<ClassData | null>(null);
  const [message, setMessage] = useState("");
  const [inviteLink, setInviteLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const userId = session?.user.id;
  const active = memberships.find((item) => item.class_id === selected);
  const ownBalance = classData?.accounts.find((account) => account.member_id === active?.id)?.balance ?? 0;

  useEffect(() => {
    setInvite(new URL(window.location.href).searchParams.get("invite") ?? "");
    if (!supabase) return;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setReady(true);
    });
    return () => subscription.unsubscribe();
  }, []);

  async function refreshMemberships(id: string, isCurrent = () => true, preferred = "") {
    if (!supabase) return;
    const { data, error } = await supabase.from("class_members")
      .select("id, class_id, role, classes(name, currency_name)")
      .eq("user_id", id).eq("is_active", true).order("created_at")
      .returns<Membership[]>();
    if (error) throw error;
    if (!isCurrent()) return;
    setMemberships(data);
    setSelected((current) => data.find((item) => item.class_id === (preferred || current))?.class_id ?? data[0]?.class_id ?? "");
  }

  useEffect(() => {
    setMemberships([]);
    setSelected("");
    setInviteLink("");
    if (!userId) return;
    let current = true;
    refreshMemberships(userId, () => current).catch((error) => {
      if (current) setMessage(error.message);
    });
    return () => { current = false; };
  }, [userId]);

  useEffect(() => {
    setClassData(null);
    if (!supabase || !userId || !selected) return;
    const client = supabase;
    let current = true;

    async function readClass() {
      const [roster, accounts, ledger, products, features] = await Promise.all([
        client.from("class_members").select("id, nickname, role").eq("class_id", selected).eq("is_active", true).order("nickname"),
        client.from("accounts").select("id, member_id, balance").eq("class_id", selected),
        client.from("ledger_entries").select("id, account_id, amount, reason").eq("class_id", selected)
          .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(20),
        client.from("shop_products").select("id, name, price, stock").eq("class_id", selected)
          .eq("is_active", true).order("name"),
        client.from("class_features").select("shop_enabled").eq("class_id", selected).maybeSingle(),
      ]);
      if (!current) return;
      const error = roster.error ?? accounts.error ?? ledger.error ?? products.error ?? features.error;
      if (error) setMessage(error.message);
      else setClassData({
        classId: selected, userId: userId!, roster: roster.data!, accounts: accounts.data!,
        ledger: ledger.data!, products: products.data!, shopEnabled: features.data?.shop_enabled ?? false,
      });
    }

    void readClass();
    return () => { current = false; };
  }, [selected, userId, revision]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage((error as { message?: string })?.message ?? "요청을 완료하지 못했어요.");
    } finally {
      setBusy(false);
    }
  }

  function sendLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email")).trim();
    void run(async () => {
      const { error } = await supabase!.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: window.location.origin + window.location.pathname },
      });
      if (error) throw error;
      setMessage("이메일로 로그인 링크를 보냈어요. 로그인한 뒤 초대 링크를 다시 열면 학급에 참여할 수 있어요.");
    });
  }

  function submitClass(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void run(async () => {
      const { data, error } = invite
        ? await supabase!.rpc("join_class_by_invite", { invite_token: invite, student_nickname: fields.get("nickname") })
        : await supabase!.rpc("create_class", { class_name: fields.get("name"), class_currency: fields.get("currency") });
      if (error) throw error;
      form.reset();
      if (invite) {
        const address = new URL(window.location.href);
        address.searchParams.delete("invite");
        window.history.replaceState(null, "", address);
        setInvite("");
      }
      await refreshMemberships(userId!, undefined, data as string);
      setMessage("학급 공간이 준비됐어요.");
    });
  }

  function createInvite() {
    void run(async () => {
      const { data, error } = await supabase!.rpc("create_student_invite", { target_class: selected });
      if (error) throw error;
      const address = new URL(window.location.pathname, window.location.origin);
      address.searchParams.set("invite", data as string);
      setInviteLink(address.href);
    });
  }

  function addProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const stock = String(fields.get("stock"));
    void run(async () => {
      const { error } = await supabase!.from("shop_products").insert({
        class_id: selected, name: String(fields.get("name")).trim(),
        price: Number(fields.get("price")), stock: stock ? Number(stock) : null,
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
    void run(async () => {
      const { error } = await supabase!.rpc("grant_reward", {
        target_member: fields.get("member"), reward_amount: Number(fields.get("amount")),
        reward_reason: String(fields.get("reason")).trim(), request_key: crypto.randomUUID(),
      });
      if (error) throw error;
      form.reset();
      setRevision((value) => value + 1);
      setMessage("학생에게 보상을 지급했어요.");
    });
  }

  function buyProduct(product: ClassData["products"][number]) {
    if (!window.confirm(`${product.name}을(를) 구매할까요?`)) return;
    void run(async () => {
      const { error } = await supabase!.rpc("purchase_product", {
        target_product: product.id, request_key: crypto.randomUUID(),
      });
      setRevision((value) => value + 1);
      if (error) throw error;
      setMessage("상품을 구매했어요.");
    });
  }

  return <main className="class-access">
    <a href="../">← SchoolNation 체험</a>
    <h1>우리 반 입장</h1>
    {!supabase ? <p>학급 서비스 연결을 준비 중이에요.</p> : !ready ? <p>로그인 상태 확인 중…</p> : <>
      {!session ? <form onSubmit={sendLogin}>
        <h2>{invite ? "초대받은 학생 로그인" : "이메일 로그인"}</h2>
        <label>이메일 <input name="email" type="email" autoComplete="email" required /></label>
        <button className="primary-button" disabled={busy}>로그인 링크 보내기</button>
      </form> : <>
        <p>{session.user.email}</p>
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          const { error } = await supabase.auth.signOut();
          if (error) throw error;
        })}>로그아웃</button>
        <form key={invite ? "join" : "create"} onSubmit={submitClass}>
          <h2>{invite ? "초대받은 학급에 참여" : "교사로 새 학급 만들기"}</h2>
          {invite ? <label>닉네임 <input name="nickname" maxLength={32} required /></label> : <>
            <label>학급 이름 <input name="name" maxLength={80} required /></label>
            <label>화폐 이름 <input name="currency" maxLength={16} defaultValue="별" required /></label>
          </>}
          <button className="primary-button" disabled={busy}>{invite ? "참여하기" : "학급 만들기"}</button>
        </form>
        {active && <section>
          <label>내 학급 <select value={selected} disabled={busy} onChange={(event) => {
            setInviteLink("");
            setMessage("");
            setSelected(event.target.value);
          }}>
            {memberships.map((item) => <option key={item.class_id} value={item.class_id}>{item.classes?.name} · {item.role === "teacher" ? "교사" : "학생"}</option>)}
          </select></label>
          {active.role === "teacher" && <>
            <button type="button" className="primary-button" disabled={busy} onClick={createInvite}>학생 초대 링크 만들기</button>
            {inviteLink && <label>7일 동안 한 번 사용할 수 있는 초대 링크
              <input readOnly value={inviteLink} onFocus={(event) => event.target.select()} />
            </label>}
          </>}
          {classData?.classId === selected && classData.userId === userId && <>
            <h2>학급 구성원</h2>
            <ul>{classData.roster.map((member) => {
              const account = classData.accounts.find((item) => item.member_id === member.id);
              return <li key={member.id}>{member.nickname}
                {account && <> · {account.balance.toLocaleString("ko-KR")} {active.classes?.currency_name}</>}
              </li>;
            })}</ul>
            {active.role === "teacher" && classData.roster.some((member) => member.role === "student") && <form onSubmit={rewardStudent}>
              <h2>학생 보상 지급</h2>
              <label>학생 <select name="member" required defaultValue="">
                <option value="" disabled>학생 선택</option>
                {classData.roster.filter((member) => member.role === "student").map((member) =>
                  <option key={member.id} value={member.id}>{member.nickname}</option>
                )}
              </select></label>
              <label>금액 <input name="amount" type="number" min={1} max={1_000_000} step={1} required /></label>
              <label>사유 <input name="reason" maxLength={240} required /></label>
              <button className="primary-button" disabled={busy}>지급하기</button>
            </form>}
            <h2>학급 상점</h2>
            {!classData.shopEnabled && <p>이 학급의 상점이 꺼져 있어요.</p>}
            {active.role === "teacher" && <form onSubmit={addProduct}>
              <label>상품 이름 <input name="name" maxLength={80} required /></label>
              <label>가격 <input name="price" type="number" min={1} max={1_000_000} step={1} required /></label>
              <label>재고 (비워 두면 무제한) <input name="stock" type="number" min={0} max={1_000_000} step={1} /></label>
              <button className="primary-button" disabled={busy}>상품 등록</button>
            </form>}
            {classData.products.length ? <ul>{classData.products.map((product) =>
              <li key={product.id}>
                {product.name} · {product.price.toLocaleString("ko-KR")} {active.classes?.currency_name} · {product.stock === null ? "재고 무제한" : `재고 ${product.stock}개`}
                {active.role === "student" && <button type="button" className="subtle-button" disabled={busy || !classData.shopEnabled || product.stock === 0 || ownBalance < product.price} onClick={() => buyProduct(product)}>
                  구매하기
                </button>}
              </li>
            )}</ul> : <p>등록된 상품이 없어요.</p>}
            <h2>최근 거래</h2>
            {classData.ledger.length ? <ul>{classData.ledger.map((entry) => {
              const account = classData.accounts.find((item) => item.id === entry.account_id);
              const owner = classData.roster.find((item) => item.id === account?.member_id);
              return <li key={entry.id}>{owner && <>{owner.nickname} · </>}{entry.reason} · {entry.amount > 0 ? "+" : ""}{entry.amount.toLocaleString("ko-KR")} {active.classes?.currency_name}</li>;
            })}</ul> : <p>아직 거래 기록이 없어요.</p>}
          </>}
        </section>}
      </>}
    </>}
    <p role="status">{message}</p>
  </main>;
}
