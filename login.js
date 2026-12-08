const form = document.querySelector("#loginForm");
const identifier = document.querySelector("#loginEmail");
const password = document.querySelector("#loginPassword");
const submit = document.querySelector("#loginSubmit");
const errorBox = document.querySelector("#loginError");
const toggle = document.querySelector("#togglePassword");

function callbackUrl() {
  const value = new URLSearchParams(location.search).get("callbackUrl") || "/";
  return value.startsWith("/") && !value.startsWith("//") ? value : "/";
}

toggle.addEventListener("click", () => {
  const visible = password.type === "text";
  password.type = visible ? "password" : "text";
  toggle.setAttribute("aria-label", visible ? "Показать пароль" : "Скрыть пароль");
  toggle.setAttribute("title", visible ? "Показать пароль" : "Скрыть пароль");
  toggle.classList.toggle("is-active", !visible);
});

identifier.addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); password.focus(); }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorBox.hidden = true;
  if (!identifier.value.trim() || !password.value) { errorBox.textContent = "Заполните оба поля"; errorBox.hidden = false; return; }
  submit.disabled = true;
  submit.classList.add("is-loading");
  submit.setAttribute("aria-label", "Выполняется вход");
  try {
    const csrfResponse = await fetch("/api/auth/csrf", { credentials: "same-origin", cache: "no-store" });
    const { csrfToken } = await csrfResponse.json();
    const response = await fetch("/api/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: identifier.value, password: password.value, csrfToken, callbackUrl: callbackUrl() }),
    });
    const result = await response.json().catch(() => ({}));
    password.value = "";
    if (!response.ok) throw new Error(result.error || "Неверный логин, email или пароль");
    const target = result.callbackUrl || "/";
    // The fragment stays in the browser, including across the session-gate redirect.
    const reportToken = /^\/shared-report\/[a-f0-9]{32}$/.test(target) && /^#[A-Za-z0-9_-]{43}$/.test(location.hash) ? location.hash : "";
    location.assign(target + reportToken);
  } catch (error) {
    password.value = "";
    errorBox.textContent = error.message || "Не удалось выполнить вход";
    errorBox.hidden = false;
    password.focus();
  } finally {
    submit.disabled = false;
    submit.classList.remove("is-loading");
    submit.setAttribute("aria-label", "Войти");
  }
});

addEventListener("pagehide", () => { password.value = ""; });
