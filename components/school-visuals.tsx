const paths = {
  home: "M3 10 12 3l9 7v10h-6v-7H9v7H3Z",
  nation: "M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0",
  students: "M2 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4a3.5 3.5 0 0 1 0 7m2 3q4 1 4 6",
  economy: "M20 8H5a2 2 0 0 1 0-4h13v4M3 6v12a2 2 0 0 0 2 2h15V8m1 4h-5a2 2 0 0 0 0 4h5Zm-4 2h.1",
  store: "M3 10l2-6h14l2 6q-1 6-6 2-3 4-6 0-5 4-6-2ZM5 14v6h14v-6M9 10l1-6m5 6-1-6",
  activity: "M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h3",
  queue: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  settings: "M4 6h8m4 0h4M4 12h3m4 0h9M4 18h10m4 0h2M16 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  next: "m9 6 6 6-6 6",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  plus: "M12 4v16M4 12h16",
  menu: "M3 6h18M3 12h18M3 18h18",
  close: "M5 5l14 14M5 19 19 5",
  bell: "M6 10a6 6 0 1 1 12 0q0 4 2 7H4q2-3 2-7m4 10q2 2 4 0",
  reset: "M4 9a8.5 8.5 0 1 1 0 6M4 4v5h5",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}

export function Wordmark() {
  return <span className="brand">
    <svg width="36" height="38" viewBox="0 0 36 38" aria-hidden="true">
      <path fill="#19624f" d="M2 4Q10 1 18 6Q26 1 34 4v22Q31 33 18 37Q5 33 2 26Z"/>
      <path d="M18 29V10M18 26Q13 23 8 23V11Q13 11 18 14M22 26l6-3V12" stroke="white" strokeWidth="2.4" fill="none" strokeLinejoin="round"/>
      <path fill="#ffca55" d="m27 0 2.4 5L35 7l-5.6 2.1L27 15l-2.2-5.9L19 7l5.8-2Z"/>
    </svg>
    SchoolNation
  </span>;
}

// All coordinates share the same horizon so the campus can shrink as one unit.
export function Campus() {
  return <svg className="campus" viewBox="0 0 560 210" aria-hidden="true">
    <circle cx="421" cy="67" r="40" fill="#ffcf69" />
    <path fill="#fffdf2" d="M93 63q2-14 20-13c4-29 43-34 51 0q23-1 25 13ZM380 83q2-11 14-10c6-18 30-18 34 1q14-3 16 9ZM485 33q2-9 13-9q13-25 29 0q13-2 16 9Z"/>
    <path d="M210 40q6-3 10 3 3-7 10-7m10-10q5-2 8 3 2-5 8-5" stroke="#618780" strokeWidth="2" fill="none" strokeLinecap="round"/>
    <path d="M34 210Q119 62 279 142Q460 49 560 105V210Z" fill="#b2d9bc"/>
    <path d="M0 210q113-114 291-56Q453 92 560 146v64" fill="#77b599"/>
    <path d="M0 210q213-70 560-36v36" fill="#bcd579"/>
    <path d="M310 171q-12 19-64 39h119q-29-25-29-39" fill="#fff0c6"/>
    {[129,166,465,507,551].map((x,i) => (
      <g key={x} transform={`translate(${x} ${[180,171,171,181,169][i]})`}>
        <ellipse rx="28" ry="4" fill="#659e65" opacity=".55"/>
        <path d="M0-8C-54-5-15-84 0-84S52-8 0-8" fill={i%2 ? "#357c65" : "#579768"}/>
        <path d="M0 0v-53M0-24l-12-11m12 1 11-12" stroke="#235f4c" strokeWidth="4" strokeLinecap="round"/>
      </g>
    ))}
    <path fill="#407d63" d="M171 178q-7-27 19-29 10-18 25 0h216q28-17 31 24Z"/>
    <path fill="#ffedc6" d="M193 106h248v65H193z"/>
    <path fill="#de7950" d="M184 111l18-30h230l19 30Z"/>
    <path stroke="#ab543d" strokeWidth="5" d="M185 111h265"/>
    <path fill="#edb378" d="M192 167h250v7H192zM193 138h248v4H193z"/>
    {[206,234,262,358,386,414].map(x => <g key={x}>
      <path fill="#417587" d={`M${x} 120h15v16h-15Zm0 26h15v16h-15Z`}/>
      <path stroke="#fff7da" strokeWidth="2" d={`M${x+7.5} 120v16m0 10v16`}/>
    </g>)}
    <path stroke="#366858" strokeWidth="3" d="M318 59V9"/>
    <path fill="#de6345" d="M319 12q12-6 23 0t21-1l-3 20q-11 6-21 0t-20 0Z"/>
    <path fill="#fff9e9" d="M284 174V84l34-29 34 29v90Z"/>
    <path fill="none" stroke="#295d58" strokeWidth="9" strokeLinejoin="round" d="m276 90 42-37 42 37"/>
    <circle cx="318" cy="99" r="17" fill="white" stroke="#da8854" strokeWidth="5"/>
    <path stroke="#265962" strokeWidth="3" fill="none" d="M318 89v11l8 4"/>
    <path fill="#356e70" d="M299 173v-26a19 19 0 0 1 38 0v26Z"/>
    <path stroke="#ffedca" strokeWidth="2" d="M318 129v43"/>
    <path stroke="#c38959" strokeWidth="5" d="M292 173h52m-58 5h64"/>
    <path fill="#3b8566" d="M98 210q-1-17 19-17 5-21 28-8 21-23 37 2 22-6 27 23Zm303 0q13-32 37-14 7-35 35-11 16-16 31 5 21-12 35 20Z"/>
    {[125,149,168,443,472,486,515].map((x,i)=><circle key={x} cx={x} cy={198-i%3*5} r="3.5" fill={i%2?"#ffd268":"#fff7d9"}/>)}
  </svg>;
}
