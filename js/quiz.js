import { db } from "./firebase-config.js";
import {
  doc,
  getDoc,
  setDoc,
  addDoc,
  deleteDoc,
  collection,
  getDocs,
  query,
  orderBy,
  serverTimestamp,
  Timestamp,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

/**
 * Gera hash SHA-256 em hexadecimal usando Web Crypto API nativa.
 */
async function sha256(text) {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Normaliza código de sala: maiúsculas e sem espaços.
 */
function normalizeRoomCode(code) {
  return String(code || "")
    .replace(/\s+/g, "")
    .toUpperCase();
}

/**
 * Gera código aleatório no formato AAA-123 (3 letras + 3 números).
 */
function generateRoomCode() {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "0123456789";
  let code = "";
  for (let i = 0; i < 3; i++) {
    code += letters.charAt(Math.floor(Math.random() * letters.length));
  }
  code += "-";
  for (let i = 0; i < 3; i++) {
    code += digits.charAt(Math.floor(Math.random() * digits.length));
  }
  return code;
}

/**
 * Escapa HTML para evitar XSS ao renderizar strings dinâmicas.
 */
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Formata Timestamp do Firestore para pt-BR.
 */
function formatTimestamp(ts) {
  if (!ts) return "—";
  const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

/**
 * Inicializa o módulo de Quiz em um container.
 * @param {Object} config
 * @param {string} config.containerId - ID do elemento HTML onde o quiz será montado.
 * @param {string} config.quizId - Identificador único da página/assunto (ex.: "astronomia-cap1").
 * @param {string} [config.title] - Título opcional exibido no cabeçalho do quiz.
 * @param {Array} config.questions - Lista de questões { question, options, correct, explanation }.
 */
export function initQuiz({ containerId, quizId, title, questions }) {
  const container = document.getElementById(containerId);
  if (!container) {
    console.error(`[Quiz] Container #${containerId} não encontrado.`);
    return;
  }

  const state = {
    mode: null, // "free" | "student" | "teacher"
    studentName: "",
    roomCode: "",
    currentIndex: 0,
    answers: [], // { chosenIndex, isCorrect }
    teacherTab: "create", // "create" | "results"
    teacherResults: [],
    teacherRoomCode: ""
  };

  function renderHome() {
    state.mode = null;
    container.innerHTML = `
      <div class="ma-quiz-wrapper">
        <div class="ma-quiz-header">
          <h2>${escapeHtml(title || "Pronto para testar seus conhecimentos?")}</h2>
          <p>Escolha como deseja realizar este quiz (${questions.length} questões):</p>
        </div>
        <div class="ma-mode-grid">
          <button type="button" class="ma-btn ma-btn-gold" data-action="start-free">
            Quiz Livre
          </button>
          <button type="button" class="ma-btn ma-btn-primary" data-action="open-student">
            Sou Aluno
          </button>
          <button type="button" class="ma-btn ma-btn-outline" data-action="open-teacher">
            Sou Professor
          </button>
        </div>
      </div>
    `;

    container.querySelector('[data-action="start-free"]').addEventListener("click", () => {
      state.mode = "free";
      state.studentName = "";
      state.roomCode = "";
      startQuiz();
    });

    container.querySelector('[data-action="open-student"]').addEventListener("click", () => {
      state.mode = "student";
      renderStudentForm();
    });

    container.querySelector('[data-action="open-teacher"]').addEventListener("click", () => {
      state.mode = "teacher";
      renderTeacherPanel();
    });
  }

  /* ========================================================================
     MODO 2: SOU ALUNO
     ======================================================================== */
  function renderStudentForm(errorMsg = "") {
    container.innerHTML = `
      <div class="ma-quiz-wrapper">
        <div class="ma-panel-top">
          <h3 class="ma-panel-title">Entrar na Sala (Aluno)</h3>
          <button type="button" class="ma-btn ma-btn-outline ma-btn-sm" data-action="back-home">Voltar</button>
        </div>
        ${errorMsg ? `<div class="ma-alert ma-alert-error">${escapeHtml(errorMsg)}</div>` : ""}
        <form id="maStudentForm">
          <div class="ma-form-group">
            <label class="ma-form-label" for="maStudentName">Nome completo</label>
            <input class="ma-input" id="maStudentName" type="text" placeholder="Ex.: Maria Silva" required value="${escapeHtml(state.studentName)}" />
          </div>
          <div class="ma-form-group">
            <label class="ma-form-label" for="maStudentRoom">Código da Sala</label>
            <input class="ma-input ma-input-code" id="maStudentRoom" type="text" placeholder="Ex.: AST-482" required value="${escapeHtml(state.roomCode)}" />
          </div>
          <div class="ma-actions-row">
            <button type="submit" class="ma-btn ma-btn-primary" id="maStudentSubmitBtn">Validar e Iniciar</button>
          </div>
        </form>
      </div>
    `;

    container.querySelector('[data-action="back-home"]').addEventListener("click", renderHome);

    const form = container.querySelector("#maStudentForm");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = container.querySelector("#maStudentName").value.trim();
      const code = normalizeRoomCode(container.querySelector("#maStudentRoom").value);
      const submitBtn = container.querySelector("#maStudentSubmitBtn");

      if (!name || !code) {
        renderStudentForm("Preencha seu nome completo e o código da sala.");
        return;
      }

      state.studentName = name;
      state.roomCode = code;
      submitBtn.disabled = true;
      submitBtn.textContent = "Validando sala...";

      try {
        const roomRef = doc(db, "rooms", code);
        const roomSnap = await getDoc(roomRef);

        if (!roomSnap.exists()) {
          renderStudentForm(`Sala "${code}" não encontrada. Verifique o código com seu professor.`);
          return;
        }

        const roomData = roomSnap.data();
        if (roomData.expiresAt && roomData.expiresAt.toDate() < new Date()) {
          renderStudentForm(`A sala "${code}" expirou e não aceita mais respostas.`);
          return;
        }

        startQuiz();
      } catch (err) {
        console.error("[Quiz] Erro ao validar sala:", err);
        renderStudentForm("Erro ao conectar com o servidor. Tente novamente em instantes.");
      }
    });
  }

  /* ========================================================================
     MODO 3: SOU PROFESSOR
     ======================================================================== */
  function renderTeacherPanel() {
    container.innerHTML = `
      <div class="ma-quiz-wrapper">
        <div class="ma-panel-top">
          <h3 class="ma-panel-title">Área do Professor</h3>
          <button type="button" class="ma-btn ma-btn-outline ma-btn-sm" data-action="back-home">Voltar</button>
        </div>
        <div class="ma-tabs">
          <button type="button" class="ma-tab-btn ${state.teacherTab === "create" ? "active" : ""}" data-tab="create">Criar Sala</button>
          <button type="button" class="ma-tab-btn ${state.teacherTab === "results" ? "active" : ""}" data-tab="results">Ver Resultados</button>
        </div>
        <div id="maTeacherTabContent"></div>
      </div>
    `;

    container.querySelector('[data-action="back-home"]').addEventListener("click", renderHome);
    container.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.teacherTab = btn.dataset.tab;
        renderTeacherPanel();
      });
    });

    if (state.teacherTab === "create") {
      renderTeacherCreateTab();
    } else {
      renderTeacherResultsTab();
    }
  }

  function renderTeacherCreateTab(feedbackHtml = "") {
    const tabContent = container.querySelector("#maTeacherTabContent");
    const generatedCode = generateRoomCode();

    tabContent.innerHTML = `
      ${feedbackHtml}
      <form id="maCreateRoomForm">
        <div class="ma-form-group">
          <label class="ma-form-label" for="maNewRoomCode">Código da Sala (gerado automaticamente)</label>
          <input class="ma-input ma-input-code" id="maNewRoomCode" type="text" value="${generatedCode}" readonly />
        </div>
        <div class="ma-form-group">
          <label class="ma-form-label" for="maRoomName">Nome da Turma (opcional)</label>
          <input class="ma-input" id="maRoomName" type="text" placeholder="Ex.: 9º Ano A - Manhã" />
        </div>
        <div class="ma-form-group">
          <label class="ma-form-label" for="maRoomPassword">Senha da Sala (para consultar resultados)</label>
          <input class="ma-input" id="maRoomPassword" type="password" placeholder="Defina uma senha" required minlength="4" />
        </div>
        <div class="ma-actions-row">
          <button type="submit" class="ma-btn ma-btn-primary" id="maCreateRoomBtn">Criar Sala (válida por 30 dias)</button>
        </div>
      </form>
    `;

    const form = tabContent.querySelector("#maCreateRoomForm");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = normalizeRoomCode(tabContent.querySelector("#maNewRoomCode").value);
      const roomName = tabContent.querySelector("#maRoomName").value.trim();
      const password = tabContent.querySelector("#maRoomPassword").value;
      const btn = tabContent.querySelector("#maCreateRoomBtn");

      if (!password) return;
      btn.disabled = true;
      btn.textContent = "Criando sala...";

      try {
        const passwordHash = await sha256(password);
        const expiresDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

        await setDoc(doc(db, "rooms", code), {
          passwordHash,
          roomName: roomName || null,
          quizId,
          createdAt: serverTimestamp(),
          expiresAt: Timestamp.fromDate(expiresDate)
        });

        renderTeacherCreateTab(`
          <div class="ma-room-badge">
            <div>
              <div style="font-size: 0.85rem; color: var(--text-muted);">Sala criada com sucesso! Compartilhe este código:</div>
              <div class="ma-room-code-text">${escapeHtml(code)}</div>
            </div>
            <button type="button" class="ma-btn ma-btn-outline ma-btn-sm" id="maCopyCodeBtn">Copiar código</button>
          </div>
        `);

        const copyBtn = container.querySelector("#maCopyCodeBtn");
        if (copyBtn) {
          copyBtn.addEventListener("click", () => {
            navigator.clipboard?.writeText(code);
            copyBtn.textContent = "Copiado!";
          });
        }
      } catch (err) {
        console.error("[Quiz] Erro ao criar sala:", err);
        renderTeacherCreateTab(`<div class="ma-alert ma-alert-error">Erro ao criar sala no Firestore. Verifique sua conexão.</div>`);
      }
    });
  }

  function renderTeacherResultsTab(errorMsg = "") {
    const tabContent = container.querySelector("#maTeacherTabContent");

    tabContent.innerHTML = `
      ${errorMsg ? `<div class="ma-alert ma-alert-error">${escapeHtml(errorMsg)}</div>` : ""}
      <form id="maResultsAuthForm">
        <div class="ma-form-group">
          <label class="ma-form-label" for="maResultsRoomCode">Código da Sala</label>
          <input class="ma-input ma-input-code" id="maResultsRoomCode" type="text" placeholder="Ex.: AST-482" required value="${escapeHtml(state.teacherRoomCode)}" />
        </div>
        <div class="ma-form-group">
          <label class="ma-form-label" for="maResultsPassword">Senha da Sala</label>
          <input class="ma-input" id="maResultsPassword" type="password" placeholder="Digite a senha" required />
        </div>
        <div class="ma-actions-row">
          <button type="submit" class="ma-btn ma-btn-primary" id="maLoadResultsBtn">Ver Resultados</button>
        </div>
      </form>
      <div id="maResultsTableArea"></div>
    `;

    const form = tabContent.querySelector("#maResultsAuthForm");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = normalizeRoomCode(tabContent.querySelector("#maResultsRoomCode").value);
      const password = tabContent.querySelector("#maResultsPassword").value;
      const btn = tabContent.querySelector("#maLoadResultsBtn");

      state.teacherRoomCode = code;
      btn.disabled = true;
      btn.textContent = "Verificando...";

      try {
        const roomRef = doc(db, "rooms", code);
        const roomSnap = await getDoc(roomRef);

        if (!roomSnap.exists()) {
          renderTeacherResultsTab(`Sala "${code}" não encontrada.`);
          return;
        }

        const inputHash = await sha256(password);
        if (roomSnap.data().passwordHash !== inputHash) {
          renderTeacherResultsTab("Senha incorreta para esta sala.");
          return;
        }

        await fetchAndRenderResults(code);
      } catch (err) {
        console.error("[Quiz] Erro ao buscar resultados:", err);
        renderTeacherResultsTab("Erro ao consultar o Firestore. Tente novamente.");
      } finally {
        const currentBtn = tabContent.querySelector("#maLoadResultsBtn");
        if (currentBtn) {
          currentBtn.disabled = false;
          currentBtn.textContent = "Ver Resultados";
        }
      }
    });
  }

  async function fetchAndRenderResults(code) {
    const area = container.querySelector("#maResultsTableArea");
    if (!area) return;

    area.innerHTML = `<p style="color: var(--text-muted); margin-top: 1rem;">Carregando resultados...</p>`;

    const resultsQuery = query(
      collection(db, "rooms", code, "results"),
      orderBy("submittedAt", "desc")
    );
    const snapshot = await getDocs(resultsQuery);
    state.teacherResults = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));

    const rowsHtml = state.teacherResults.length
      ? state.teacherResults
          .map(
            (r) => `
          <tr>
            <td>${escapeHtml(r.studentName)}</td>
            <td><strong>${r.score}/${r.totalQuestions}</strong></td>
            <td>${escapeHtml(r.quizId || "—")}</td>
            <td>${escapeHtml(formatTimestamp(r.submittedAt))}</td>
          </tr>
        `
          )
          .join("")
      : `<tr><td colspan="4" style="text-align: center; color: var(--text-muted);">Nenhum aluno enviou respostas ainda.</td></tr>`;

    area.innerHTML = `
      <div class="ma-panel">
        <div class="ma-actions-row" style="justify-content: space-between; margin-top: 0; margin-bottom: 0.75rem;">
          <span style="font-size: 0.9rem; color: var(--text-muted);">
            Sala <strong>${escapeHtml(code)}</strong> • ${state.teacherResults.length} envio(s)
          </span>
          <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
            <button type="button" class="ma-btn ma-btn-outline ma-btn-sm" id="maRefreshResultsBtn">Atualizar Lista</button>
            <button type="button" class="ma-btn ma-btn-primary ma-btn-sm" id="maExportCsvBtn">Exportar CSV</button>
            <button type="button" class="ma-btn ma-btn-danger ma-btn-sm" id="maDeleteRoomBtn">Apagar Sala</button>
          </div>
        </div>
        <div class="ma-table-wrap">
          <table class="ma-table">
            <thead>
              <tr>
                <th>Nome do Aluno</th>
                <th>Pontuação</th>
                <th>Assunto</th>
                <th>Data/Hora</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;

    area.querySelector("#maRefreshResultsBtn").addEventListener("click", () => fetchAndRenderResults(code));
    area.querySelector("#maExportCsvBtn").addEventListener("click", () => exportResultsCsv(code));
    area.querySelector("#maDeleteRoomBtn").addEventListener("click", () => deleteRoomAndResults(code));
  }

  function exportResultsCsv(code) {
    const header = ["Nome do Aluno", "Pontuacao", "Total", "Assunto", "Data/Hora"];
    const lines = [header.join(";")];

    state.teacherResults.forEach((r) => {
      const row = [
        `"${String(r.studentName || "").replace(/"/g, '""')}"`,
        r.score ?? 0,
        r.totalQuestions ?? 0,
        `"${String(r.quizId || "").replace(/"/g, '""')}"`,
        `"${formatTimestamp(r.submittedAt)}"`
      ];
      lines.push(row.join(";"));
    });

    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `resultados-${code}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function deleteRoomAndResults(code) {
    if (!confirm(`Tem certeza que deseja apagar a sala ${code} e todos os resultados? Esta ação não pode ser desfeita.`)) {
      return;
    }

    try {
      const resultsSnap = await getDocs(collection(db, "rooms", code, "results"));
      const batch = writeBatch(db);
      resultsSnap.docs.forEach((d) => batch.delete(d.ref));
      batch.delete(doc(db, "rooms", code));
      await batch.commit();

      state.teacherResults = [];
      state.teacherRoomCode = "";
      renderTeacherResultsTab();
      const area = container.querySelector("#maResultsTableArea");
      if (area) {
        area.innerHTML = `<div class="ma-alert ma-alert-success" style="margin-top: 1rem;">Sala <strong>${escapeHtml(code)}</strong> apagada com sucesso.</div>`;
      }
    } catch (err) {
      console.error("[Quiz] Erro ao apagar sala:", err);
      alert("Não foi possível apagar a sala. Tente novamente.");
    }
  }

  /* ========================================================================
     EXECUÇÃO DO QUIZ (LIVRE E ALUNO)
     ======================================================================== */
  function startQuiz() {
    state.currentIndex = 0;
    state.answers = [];
    renderQuestion();
  }

  function renderQuestion() {
    const q = questions[state.currentIndex];
    const total = questions.length;
    const letters = ["A", "B", "C", "D", "E"];
    const pct = Math.round((state.currentIndex / total) * 100);

    const badgeText =
      state.mode === "student"
        ? `${state.studentName} • Sala ${state.roomCode}`
        : "Quiz Livre";

    container.innerHTML = `
      <div class="ma-quiz-wrapper">
        <div class="ma-question-meta">
          <span>Pergunta ${state.currentIndex + 1} de ${total}</span>
          <span>${escapeHtml(badgeText)}</span>
        </div>
        <div class="ma-progress-bar">
          <div class="ma-progress-fill" style="width: ${pct}%"></div>
        </div>
        <h3 class="ma-question-title">${escapeHtml(q.question)}</h3>
        <div class="ma-options-list">
          ${q.options
            .map(
              (opt, idx) => `
            <button type="button" class="ma-option-btn" data-index="${idx}">
              <span class="ma-option-letter">${letters[idx] || idx + 1})</span>
              <span>${escapeHtml(opt)}</span>
            </button>
          `
            )
            .join("")}
        </div>
        <div id="maQuestionFeedback"></div>
        <div class="ma-actions-row">
          <button type="button" class="ma-btn ma-btn-primary" id="maNextBtn" style="display: none;">
            ${state.currentIndex === total - 1 ? "Finalizar Quiz" : "Próxima pergunta"}
          </button>
        </div>
      </div>
    `;

    const optionBtns = container.querySelectorAll(".ma-option-btn");
    const feedbackEl = container.querySelector("#maQuestionFeedback");
    const nextBtn = container.querySelector("#maNextBtn");

    optionBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const chosenIndex = Number(btn.dataset.index);
        const isCorrect = chosenIndex === q.correct;

        optionBtns.forEach((b) => (b.disabled = true));
        optionBtns[q.correct].classList.add("correct");
        if (!isCorrect) {
          btn.classList.add("wrong");
        }

        state.answers.push({ chosenIndex, isCorrect });

        feedbackEl.innerHTML = `
          <div class="ma-alert ${isCorrect ? "ma-alert-success" : "ma-alert-error"}" style="margin-top: 1rem; margin-bottom: 0;">
            ${isCorrect ? "Correto! " : "Não foi dessa vez. "}${escapeHtml(q.explanation || "")}
          </div>
        `;

        const fill = container.querySelector(".ma-progress-fill");
        if (fill) {
          fill.style.width = `${Math.round(((state.currentIndex + 1) / total) * 100)}%`;
        }
        nextBtn.style.display = "inline-flex";
      });
    });

    nextBtn.addEventListener("click", () => {
      if (state.currentIndex < total - 1) {
        state.currentIndex++;
        renderQuestion();
      } else {
        finishQuiz();
      }
    });
  }

  async function finishQuiz() {
    const total = questions.length;
    const score = state.answers.filter((a) => a.isCorrect).length;
    const grade = ((score / total) * 10).toFixed(1).replace(".", ",");

    let submissionBanner = "";
    if (state.mode === "student") {
      try {
        await addDoc(collection(db, "rooms", state.roomCode, "results"), {
          studentName: state.studentName,
          score,
          totalQuestions: total,
          quizId,
          submittedAt: serverTimestamp()
        });
        submissionBanner = `
          <div class="ma-alert ma-alert-success">
            Nota enviada com sucesso para a turma (Sala <strong>${escapeHtml(state.roomCode)}</strong>)!
          </div>
        `;
      } catch (err) {
        console.error("[Quiz] Erro ao enviar resultado:", err);
        submissionBanner = `
          <div class="ma-alert ma-alert-error">
            Não foi possível enviar sua nota para a sala ${escapeHtml(state.roomCode)}. Avise seu professor.
          </div>
        `;
      }
    }

    const gabaritoHtml = questions
      .map((q, idx) => {
        const ans = state.answers[idx];
        const ok = ans?.isCorrect;
        return `
          <div class="ma-gabarito-item ${ok ? "ok" : "fail"}">
            <div class="ma-gabarito-q">${idx + 1}. ${escapeHtml(q.question)}</div>
            <div><strong>Resposta correta:</strong> ${escapeHtml(q.options[q.correct])}</div>
            ${q.explanation ? `<div class="ma-gabarito-exp">${escapeHtml(q.explanation)}</div>` : ""}
          </div>
        `;
      })
      .join("");

    container.innerHTML = `
      <div class="ma-quiz-wrapper">
        ${submissionBanner}
        <div class="ma-score-box">
          <div style="font-size: 0.9rem; color: var(--text-muted); margin-bottom: 0.25rem;">Sua pontuação</div>
          <div class="ma-score-value">${score} / ${total} <span style="font-size: 1rem; color: var(--text-muted);">(Nota ${grade})</span></div>
        </div>
        <h3 class="ma-panel-title">Gabarito Comentado</h3>
        <div class="ma-gabarito-list">${gabaritoHtml}</div>
        <div class="ma-actions-row">
          <button type="button" class="ma-btn ma-btn-outline" id="maBackToModesBtn">Voltar aos modos</button>
          <button type="button" class="ma-btn ma-btn-primary" id="maRetryBtn">Refazer Quiz</button>
        </div>
      </div>
    `;

    container.querySelector("#maBackToModesBtn").addEventListener("click", renderHome);
    container.querySelector("#maRetryBtn").addEventListener("click", startQuiz);
  }

  renderHome();
}
