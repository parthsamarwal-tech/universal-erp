import { useEffect, useState } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { auth } from "./firebase";

const modules = [
  ["Building2", "Company & Branches", "Multi-company setup and branch administration"],
  ["Users", "People & HR", "Employees, roles, payroll and accountability"],
  ["Wallet", "Finance", "Accounts, billing, expenses and cashflow"],
  ["Package", "Inventory", "Items, warehouses, purchasing and stock"],
  ["ChartNoAxesCombined", "Analytics", "MIS dashboards and business intelligence"],
  ["Workflow", "Automation", "Approvals, alerts and scheduled workflows"]
];

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [apiStatus, setApiStatus] = useState("Checking API…");

  useEffect(() => onAuthStateChanged(auth, setUser), []);
  useEffect(() => {
    const base = import.meta.env.VITE_API_BASE_URL;
    fetch(`${base}/health`).then(r => {
      if (!r.ok) throw new Error("API unavailable");
      return r.json();
    }).then(() => setApiStatus("Cloudflare API connected"))
      .catch(() => setApiStatus("API not connected yet"));
  }, []);

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">U</span><div><b>Universal ERP</b><small>Business operating system</small></div></div>
      <div className="nav-label">WORKSPACE</div>
      <a className="nav active">◫　Overview</a>
      <a className="nav">▦　All modules</a>
      <a className="nav">♙　Users & access</a>
      <a className="nav">⚙　Settings</a>
      <div className="sidebar-foot">Secure multi-tenant workspace</div>
    </aside>
    <main className="main">
      <header><div><span className="eyebrow">UNIVERSAL WORKSPACE</span><h1>Business overview</h1><p>One platform to manage every business.</p></div>
        <div className="account">{user ? <><span>{user.email}</span><button onClick={() => signOut(auth)}>Sign out</button></> : <span>Firebase authentication setup pending</span>}</div>
      </header>
      <section className="hero"><div><span className="pill">MULTI-INDUSTRY ERP</span><h2>Run every operation.<br/>From one workspace.</h2><p>Connect your companies, teams, finance and operations in one secure platform.</p></div><div className="hero-art"><div className="orbit o1"></div><div className="orbit o2"></div><div className="core">U</div></div></section>
      <section className="section-head"><div><h2>Core business modules</h2><p>Industry packages can be enabled per company.</p></div><span className="status">{apiStatus}</span></section>
      <section className="cards">{modules.map(([icon, title, desc], i) => <article className="module" key={title}><div className={`module-icon c${i}`}>{["▣","♙","₹","▤","▥","↗"][i]}</div><h3>{title}</h3><p>{desc}</p><span className="soon">Foundation module</span></article>)}</section>
      <footer>Universal ERP · Foundation build · Firebase + Cloudflare</footer>
    </main>
  </div>;
}