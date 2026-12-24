// ============================================================
// COPIAR AS AULAS DE UM DIA PARA OUTRO (Agenda do professor)
// ============================================================
// Ex: o professor montou a terça-feira com vários alunos e quer a próxima terça
// igual. Ele escolhe as aulas do dia (todas vêm marcadas), o dia de destino e,
// se quiser, repete nas semanas seguintes. Cada aula é criada com o mesmo aluno,
// horário, duração, modalidade e idioma; depois ele edita ou cancela as que mudam.
// Horário ocupado no destino (ou que já passou) é pulado e aparece no resumo.
// ============================================================

const STATUS_COPIAVEIS = ["agendada", "concluida", "nao-realizada"];
const SEMANAS_PARA_REPETIR = 8;

function aulasCopiaveisDoDia(dataIso) {
  return aulasCache
    .filter((a) => a.data === dataIso && !a.remarcadaPara && STATUS_COPIAVEIS.includes(a.status))
    .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
}

function nomeDoAlunoDaAula(a) {
  const aluno = alunosCache.find((x) => x.id === a.alunoId) || alunosSemAppCache.find((x) => x.id === a.alunoId);
  return aluno ? aluno.nome : a.alunoNome;
}

function alunoAindaExiste(alunoId) {
  return alunosCache.some((x) => x.id === alunoId) || alunosSemAppCache.some((x) => x.id === alunoId);
}

function somarDiasISO(dataIso, dias) {
  const d = new Date(`${dataIso}T12:00:00`);
  d.setDate(d.getDate() + dias);
  return chaveDataISO(d);
}

// O mesmo dia da semana, na primeira semana que ainda não passou
function proximoMesmoDiaDaSemana(dataIso) {
  const hoje = dataDeHojeISO();
  let destino = somarDiasISO(dataIso, 7);
  while (destino < hoje) destino = somarDiasISO(destino, 7);
  return destino;
}

function garantirModalCopiarAulas() {
  let modal = document.getElementById("modal-copiar-aulas");
  if (modal) return modal;
  modal = document.createElement("div");
  modal.id = "modal-copiar-aulas";
  modal.className = "modal-oculto";
  modal.innerHTML = `
    <div class="modal-conteudo modal-copiar-aulas" role="dialog" aria-labelledby="titulo-copiar-aulas">
      <div class="modal-cabecalho">
        <h3 id="titulo-copiar-aulas">${icone("copy")} Copiar aulas</h3>
        <button type="button" class="btn-fechar-modal" title="Fechar" aria-label="Fechar" onclick="fecharCopiarAulas()">${icone("x")}</button>
      </div>
      <div id="corpo-copiar-aulas"></div>
    </div>`;
  modal.addEventListener("click", (e) => { if (e.target === modal) fecharCopiarAulas(); });
  document.body.appendChild(modal);
  return modal;
}

let origemCopiarAulas = null;

function abrirCopiarAulas(dataIso) {
  if (!dataIso) return;
  origemCopiarAulas = dataIso;
  garantirModalCopiarAulas().classList.remove("modal-oculto");
  const corpo = document.getElementById("corpo-copiar-aulas");
  const aulas = aulasCopiaveisDoDia(dataIso);
  if (!aulas.length) {
    corpo.innerHTML = `<p class="vazio">Não há aulas em ${escapeHtml(formatarDataBR(dataIso))} para copiar.</p>`;
    return;
  }
  const destino = proximoMesmoDiaDaSemana(dataIso);
  corpo.innerHTML = `
    <p class="dica-plano">Aulas de <strong>${escapeHtml(rotuloDiaCopiar(dataIso))}</strong>. Desmarque as que não quer copiar.</p>
    <div class="lista-copiar-aulas">
      ${aulas.map((a) => `
        <label class="item-copiar-aula">
          <input type="checkbox" value="${a.id}" checked>
          <span class="hora-copiar">${escapeHtml(faixaHorario(a.horaInicio, a.horaFim))}</span>
          <span class="nome-copiar">${escapeHtml(nomeDoAlunoDaAula(a))}</span>
          <span class="badge-modalidade badge-${a.modalidade}">${legendaModalidade(a.modalidade)}</span>
          ${badgeIdiomaAula(a)}
          ${alunoAindaExiste(a.alunoId) ? "" : '<span class="badge-status badge-status-recusada">aluno removido</span>'}
        </label>`).join("")}
    </div>
    <div class="linha-copiar-destino">
      <label for="copiar-para">Copiar para o dia</label>
      <input type="date" id="copiar-para" value="${destino}" min="${dataDeHojeISO()}" onchange="atualizarResumoCopiar()">
    </div>
    <div class="linha-copiar-destino">
      <label for="copiar-semanas">E repetir</label>
      <select id="copiar-semanas" onchange="atualizarResumoCopiar()">
        <option value="0">só nesse dia</option>
        ${Array.from({ length: SEMANAS_PARA_REPETIR }, (_, i) => i + 1).map((n) =>
          `<option value="${n}">nas ${n === 1 ? "próxima semana" : `próximas ${n} semanas`} também</option>`).join("")}
      </select>
    </div>
    <p class="resumo-copiar" id="resumo-copiar"></p>
    <div class="acoes-copiar">
      <button type="button" class="btn btn-primario" id="btn-confirmar-copiar" onclick="confirmarCopiarAulas()">Copiar aulas</button>
      <button type="button" class="btn btn-secundario" onclick="fecharCopiarAulas()">Voltar</button>
    </div>
    <p class="status-msg" id="status-copiar-aulas"></p>`;
  corpo.querySelector(".lista-copiar-aulas").addEventListener("change", atualizarResumoCopiar);
  atualizarResumoCopiar();
}

function fecharCopiarAulas() {
  const modal = document.getElementById("modal-copiar-aulas");
  if (modal) modal.classList.add("modal-oculto");
  origemCopiarAulas = null;
}

function rotuloDiaCopiar(dataIso) {
  const nome = NOMES_DIAS_CURTOS_PROF[new Date(`${dataIso}T12:00:00`).getDay()];
  return `${nome}, ${formatarDataBR(dataIso)}`;
}

function datasDeDestinoCopiar() {
  const primeiro = document.getElementById("copiar-para").value;
  const semanas = Number(document.getElementById("copiar-semanas").value) || 0;
  if (!primeiro) return [];
  return Array.from({ length: semanas + 1 }, (_, i) => somarDiasISO(primeiro, i * 7));
}

function aulasEscolhidasParaCopiar() {
  const ids = [...document.querySelectorAll(".lista-copiar-aulas input:checked")].map((c) => c.value);
  return aulasCopiaveisDoDia(origemCopiarAulas).filter((a) => ids.includes(a.id));
}

function atualizarResumoCopiar() {
  const resumo = document.getElementById("resumo-copiar");
  if (!resumo) return;
  const aulas = aulasEscolhidasParaCopiar();
  const datas = datasDeDestinoCopiar();
  if (!aulas.length || !datas.length) { resumo.textContent = "Escolha pelo menos uma aula e o dia."; return; }
  const total = aulas.length * datas.length;
  resumo.innerHTML = `Vai criar <strong>${total} aula${total > 1 ? "s" : ""}</strong>: ${aulas.length} em ${datas.length === 1
    ? escapeHtml(rotuloDiaCopiar(datas[0]))
    : `${datas.length} dias (${datas.map((d) => escapeHtml(formatarDataBR(d).slice(0, 5))).join(", ")})`}.`;
}

// Já existe aula (que ocupa o horário) que bate com essa, no dia de destino?
function choqueNoDestino(dataIso, inicio, fim) {
  return aulasCache.find((x) => x.data === dataIso && !x.remarcadaPara && STATUS_QUE_OCUPAM.includes(x.status) &&
    minutosDoHorario(x.horaInicio) < fim && minutosDoHorario(x.horaFim || somarMinutos(x.horaInicio, 60)) > inicio);
}

async function confirmarCopiarAulas() {
  const status = document.getElementById("status-copiar-aulas");
  const botao = document.getElementById("btn-confirmar-copiar");
  const aulas = aulasEscolhidasParaCopiar();
  const datas = datasDeDestinoCopiar();
  if (!aulas.length) { status.textContent = "Marque pelo menos uma aula."; return; }
  if (!datas.length) { status.textContent = "Escolha o dia de destino."; return; }
  if (datas[0] < dataDeHojeISO()) { status.textContent = "Escolha hoje ou um dia que ainda vai chegar."; return; }
  if (datas.includes(origemCopiarAulas)) { status.textContent = "O destino é o mesmo dia das aulas. Escolha outro dia."; return; }

  botao.disabled = true;
  const criadas = [];
  const puladas = [];
  const agora = new Date();
  for (const data of datas) {
    for (const a of aulas) {
      const descricao = `${formatarDataBR(data).slice(0, 5)} ${a.horaInicio} ${nomeDoAlunoDaAula(a)}`;
      if (!alunoAindaExiste(a.alunoId)) { puladas.push(`${descricao} (aluno removido)`); continue; }
      if (new Date(`${data}T${a.horaInicio}:00`) < agora) { puladas.push(`${descricao} (horário já passou)`); continue; }
      const inicio = minutosDoHorario(a.horaInicio);
      const fim = a.horaFim ? minutosDoHorario(a.horaFim) : inicio + duracaoDasAulas(idiomaValido(a.idioma));
      const choque = choqueNoDestino(data, inicio, fim);
      if (choque) { puladas.push(`${descricao} (bate com a aula de ${choque.alunoNome} às ${choque.horaInicio})`); continue; }
      status.textContent = `Copiando ${criadas.length + puladas.length + 1} de ${aulas.length * datas.length}...`;
      try {
        await agendarAula(professorIdAtual, data, a.horaInicio, a.horaFim || somarMinutos(a.horaInicio, fim - inicio),
          a.modalidade, a.alunoId, nomeDoAlunoDaAula(a), false, a.idioma, "agendada", false, !!(a.foraDaGrade || a.horarioSugerido));
        criadas.push({ ...a, data });
      } catch (e) {
        console.warn("Não foi possível copiar a aula:", e);
        puladas.push(`${descricao} (${/reservado/.test(e.message || "") ? "horário ocupado" : "não foi possível gravar"})`);
      }
    }
  }
  avisarAlunosDasAulasCopiadas(criadas);
  botao.disabled = false;
  if (!puladas.length) {
    fecharCopiarAulas();
    avisar(`${criadas.length} aula${criadas.length > 1 ? "s copiadas" : " copiada"}. Para mudar alguma, abra o dia na Agenda e use "Editar" ou "Cancelar".`);
    return;
  }
  status.innerHTML = `${criadas.length ? `<strong>${criadas.length} aula${criadas.length > 1 ? "s copiadas" : " copiada"}.</strong> ` : ""}Não ${puladas.length > 1 ? "foram copiadas" : "foi copiada"}:<br>${puladas.map((p) => `• ${escapeHtml(p)}`).join("<br>")}`;
}

// Um aviso por aluno do app, com as datas das aulas que ele ganhou
function avisarAlunosDasAulasCopiadas(criadas) {
  const porAluno = {};
  criadas.filter((a) => alunosCache.some((x) => x.id === a.alunoId)).forEach((a) => {
    (porAluno[a.alunoId] = porAluno[a.alunoId] || []).push(a);
  });
  const lote = db.batch();
  let algum = false;
  Object.entries(porAluno).forEach(([alunoId, lista]) => {
    const quando = lista.map((a) => `${formatarDataBR(a.data).slice(0, 5)} às ${a.horaInicio}`).join(", ");
    let texto = lista.length === 1
      ? `Seu professor marcou uma aula de ${IDIOMAS[idiomaValido(lista[0].idioma)].nome} para você: ${formatarDataBR(lista[0].data)} às ${lista[0].horaInicio}.`
      : `Seu professor marcou ${lista.length} aulas para você: ${quando}.`;
    if (texto.length > 300) texto = `Seu professor marcou ${lista.length} aulas para você, a partir de ${formatarDataBR(lista[0].data)}. Veja no app.`;
    lote.set(db.collection("usuarios").doc(alunoId).collection("notificacoes").doc(), notificacaoParaAluno("aula-marcada", texto, lista[0].idioma));
    algum = true;
  });
  if (algum) lote.commit().catch((e) => console.warn("Não foi possível avisar os alunos das aulas copiadas:", e));
}
