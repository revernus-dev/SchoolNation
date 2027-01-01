"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type Student = { login: string; nickname: string };
type Issue = Student & { password?: string; error?: string };
type Props = { client: SupabaseClient; room: string; refresh: () => void };

export function parseRoster(text: string) {
  const rows = text.trim().split(/\r?\n/).filter(line => line.trim());
  if (!rows.length || rows.length > 60) throw Error("한 번에 1~60명을 입력해 주세요.");
  const ids = new Set<string>();
  return rows.map((line, index) => {
    const match = /^([a-zA-Z0-9]{1,16})[ \t]+(.{1,32})$/.exec(line.trim());
    if (!match || match[2].includes("\t")) throw Error((index + 1) + "번째 줄에 아이디와 별명을 띄어 써 주세요.");
    const login = match[1].toLowerCase();
    if (ids.has(login)) throw Error(login + " 아이디를 두 번 입력했어요.");
    ids.add(login);
    return { login, nickname: match[2].trim() };
  });
}

export default function StudentAccounts({ client, room, refresh }: Props) {
  const [roster, setRoster] = useState<Student[]>([]);
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const [results, setResults] = useState<Issue[]>([]);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const mounted = useRef(false);
  const lock = useRef(false);
  useEffect(() => {
    let current = true;
    mounted.current = true;
    client.rpc("school_access", { target_class: room }).then(({ data, error }) => {
      if (!current) return;
      if (error || !data?.code) {
        setNote("학생 명단을 불러올 수 없어요. 교사 계정을 확인해 주세요.");
        return;
      }
      setCode(data.code);
      setRoster(data.roster);
    });
    return () => { current = false; mounted.current = false; };
  }, [client, room, retry]);

  async function issue(rows: Student[], operation: "create" | "reset") {
    if (lock.current || !code) return;
    if (operation === "reset" && !window.confirm(rows[0].nickname + " 학생의 비밀번호를 새로 발급할까요?")) return;
    lock.current = true;
    setBusy(true);
    setResults([]);
    const issued: Issue[] = [];
    try {
      for (const row of rows) {
        if (!mounted.current) break;
        setNote((issued.length + 1) + " / " + rows.length + "명 처리 중이에요. 이 화면에 머물러 주세요.");
        try {
          const { data, error } = await client.functions.invoke("student-accounts", {
            body: { room, operation, ...row },
          });
          if (error || !data?.password) {
            const status = error?.context?.status;
            issued.push({ ...row, error: status === 409 ? "이미 등록된 아이디" : status === 422 ? "학급 정원 초과" : "발급 실패" });
            if (status !== 409) break;
          } else issued.push({ ...row, password: data.password });
        } catch {
          issued.push({ ...row, error: "연결 실패" });
          break;
        }
      }
    } finally {
      lock.current = false;
      if (mounted.current) {
        setBusy(false);
        setResults(issued);
        const count = issued.filter(row => row.password).length;
        setNote(rows.length === count ? count + "명 발급 완료" :
          rows.length + "명 중 " + count + "명 발급 완료. 명단을 확인하고 누락된 학생만 다시 시도해 주세요.");
        setRetry(v => v + 1);
        refresh();
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const rows = parseRoster(String(new FormData(event.currentTarget).get("rows") ?? ""));
      const duplicate = rows.find(row => roster.some(item => item.login === row.login));
      if (duplicate) throw Error(duplicate.login + " 아이디가 이미 등록되어 있어요.");
      if (rows.length + roster.length > 60) throw Error("한 학급에 학생 계정을 60개까지 발급할 수 있어요.");
      void issue(rows, "create");
    } catch (error) {
      setNote((error as Error).message);
    }
  }

  return <section className="class-panel student-accounts" aria-label="학생 계정 관리">
    <h2>학생 계정 관리</h2>
    {code && <p>우리 반 코드 <strong>{code}</strong></p>}
    {!code && note && <button className="subtle-button" onClick={() => { setNote(""); setRetry(v => v + 1); }}>다시 불러오기</button>}
    <form onSubmit={submit}>
      <label>아이디와 별명
        <textarea required rows={4} disabled={busy} name="rows" placeholder={"01 햇살\n02 새싹"} maxLength={3200} />
      </label>
      <p>한 줄에 한 명씩 입력하세요. 아이디는 영문과 숫자로 최대 16자, 별명은 최대 32자예요. 실명은 쓰지 않아도 돼요.</p>
      <button className="primary-button" disabled={!code || busy || !!results.length}>학생 계정 발급</button>
    </form>
    <p role="status">{note}</p>
    {!!results.length && <div className="issued">
      <p>비밀번호는 여기서만 보여요. 학생에게 개별 전달한 뒤 닫아 주세요.</p>
      <ul>{results.map(row => <li key={row.login}>
        <span>{row.login} · {row.nickname}</span><code>{row.password ?? row.error}</code>
      </li>)}</ul>
      <button className="subtle-button" onClick={() => { setResults([]); setNote(""); }}>발급 결과 닫기</button>
    </div>}
    {!!roster.length && <ul>{roster.map(row => <li key={row.login}>
      <span>{row.login} · {row.nickname}</span>
      <button type="button" className="subtle-button" disabled={busy || !!results.length}
        onClick={() => void issue([row], "reset")}>비밀번호 재발급</button>
    </li>)}</ul>}
  </section>;
}
