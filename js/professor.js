// ============================================================
// PAINEL DO PROFESSOR
// ============================================================
// Cada aluno é um bloco de "acordeão": clica para abrir/fechar.
// Dentro do bloco, abas: Vocabulário (por letra), Recados,
// Relatório de aulas, Aulas marcadas e Sala de aula. O sistema guarda, por aluno e por letra,
// a última vez que o professor abriu aquela letra — o destaque
// de "novidade" (bolinha âmbar) some só na letra clicada, não
// no aluno inteiro.
// ============================================================

let professorIdAtual = null;
let alunosCache = []; // [{id, nome, ...}]
const estadoAlunos = {}; // por alunoId: ver garantirEstado()
let aulasCache = []; // todas as aulas (de todos os alunos) deste professor
let alunosSemAppCache = []; // alunos cadastrados pelo professor, que não usam o app
let configAgendaAtual = null; // {duracaoAulaMinutos, modalidades, disponibilidade}
let mesCalendarioProfessor = null; // Date do 1º dia do mês exibido no calendário da agenda
let diaSelecionadoProfessor = null; // "AAAA-MM-DD" do dia clicado no calendário, ou null
let overridesAgendaCache = {}; // {"AAAA-MM-DD": {fechado, blocos}} — exceções pontuais por dia
let anotacoesAgendaCache = {}; // {docId: {tipo:"dia"|"aula", data, texto}} — registros privados do professor
let rascunhosAnotacoes = {}; // {docId: texto digitado e ainda não salvo} — sobrevive aos re-renders em tempo real
let ultimaAssinaturaAnotacoes = null; // "snapshot" das anotações do dia na última vez que os campos foram (re)montados
let diaEditorRenderizadoPara = null; // último dia pra quem o editor de disponibilidade foi montado
let ultimaAssinaturaEditor = null; // "snapshot" do override desse dia na última vez que o editor foi (re)montado

// Períodos padrão exibidos na configuração de disponibilidade — cada um vira
// um bloco de horário independente dentro do dia (a agenda já suportava
// múltiplos blocos por dia, só a tela só deixava configurar um).
const PERIODOS_DIA = [
  { chave: "manha", nome: "Manhã", padraoInicio: "08:00", padraoFim: "12:00" },
  { chave: "tarde", nome: "Tarde", padraoInicio: "13:00", padraoFim: "18:00" },
  { chave: "noite", nome: "Noite", padraoInicio: "19:00", padraoFim: "22:00" }
];

// Classifica um horário de início dentro de um dos períodos acima, pra
// reconstruir a tela a partir dos blocos já salvos no Firestore.
function periodoDoHorario(horaInicio) {
  const hora = Number((horaInicio || "0").split(":")[0]);
  if (hora < 12) return "manha";
  if (hora < 18) return "tarde";
  return "noite";
}
const DURACAO_PADRAO_MINUTOS = 50;

// Mensagem de erro de uma gravação. "permission-denied" num recurso que funciona
// nos testes quase sempre quer dizer que as regras do Firestore publicadas estão
// mais antigas que o site (o site sobe sozinho; as regras precisam ser publicadas).
function mensagemErroGravacao(erro, padrao) {
  if (erro && erro.code === "permission-denied") {
    return `${padrao}\n\nO banco recusou a gravação (permissão negada). Provavelmente as regras do Firestore estão desatualizadas: publique o arquivo firestore.rules (firebase deploy --only firestore:rules, ou cole no Console do Firebase → Firestore → Regras).`;
  }
  return `${padrao} Tente novamente.`;
}

exigirLogin("professor");

auth.onAuthStateChanged(async (user) => {
  if (!user) return;
  professorIdAtual = user.uid;
  const perfil = (await db.collection("usuarios").doc(user.uid).get()).data();
  document.getElementById("nome-usuario").textContent = perfil.nome;
  document.getElementById("codigo-professor").textContent = perfil.codigoProfessor;
  document.getElementById("codigo-topo").textContent = perfil.codigoProfessor || "—";
  garantirCodigoNoIndice(user.uid, perfil.codigoProfessor);
  prepararSeletorIdioma(perfil);
  // Boas-vindas no idioma que ensina (no escolhido no topo; ensinando vários, um deles sorteado)
  const idiomaDaSaudacao = idiomasAtuaisProfessor.includes(idiomaAtivoProfessor) ? idiomaAtivoProfessor :
    idiomasAtuaisProfessor[Math.floor(Math.random() * idiomasAtuaisProfessor.length)];
  montarBoasVindas(document.getElementById("eyebrow-professor"), idiomaDaSaudacao, "professor");

  const hoje = new Date();
  mesCalendarioProfessor = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
  await carregarConfigAgenda();
  preencherWhatsappConfiguracoes();
  preencherAvisoDiaSemAula();
  montarMensagensWhatsapp(); // só aqui: redesenhar apagaria um texto ainda não salvo

  carregarAlunos(user.uid);
  escutarAlunosSemApp(user.uid);
  escutarAulasDoProfessor(user.uid);
  escutarOverridesAgenda(user.uid);
  escutarAnotacoesAgenda(user.uid);
  escutarNotificacoesProfessor(user.uid);
  escutarBiblioteca(user.uid);
  escutarChecklistProfessor(user.uid);
  montarCalendarioProfessor();
});

// -------------------- NOTIFICAÇÕES DO PROFESSOR --------------------
// Criadas pelos alunos do app: aula marcada, pedido de reposição, aula cancelada.
// O sino mostra quantas ainda não foram lidas; abrir a lista marca todas como lidas.

let notificacoesProfessorCache = [];
const ICONES_NOTIFICACAO_PROFESSOR = { "aluno-marcou-aula": "calendar-plus", "aluno-pediu-reposicao": "ticket", "aluno-sugeriu-horario": "calendar-plus", "aluno-cancelou-aula": "circle-x", "dia-sem-aula": "calendar" };

function escutarNotificacoesProfessor(uid) {
  db.collection("usuarios").doc(uid).collection("notificacoes")
    .orderBy("criadoEm", "desc").limit(30)
    .onSnapshot((snap) => {
      notificacoesProfessorCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderizarNotificacoesProfessor();
    }, (e) => console.warn("Não foi possível carregar as notificações:", e));
}

function renderizarNotificacoesProfessor() {
  const naoLidas = notificacoesProfessorCache.filter((n) => !n.lida).length;
  const contador = document.getElementById("contador-notificacoes");
  contador.textContent = naoLidas > 9 ? "9+" : String(naoLidas);
  contador.hidden = naoLidas === 0;
  document.getElementById("btn-notificacoes").setAttribute("aria-label", naoLidas ? `Notificações (${naoLidas} não lidas)` : "Notificações");
  document.getElementById("lista-notificacoes").innerHTML = notificacoesProfessorCache.length ? notificacoesProfessorCache.map((n) => `
    <div class="item-notificacao${n.lida ? "" : " nao-lida"}">
      <span class="icone-notificacao">${icone(ICONES_NOTIFICACAO_PROFESSOR[n.tipo] || "bell")}</span>
      <div>
        <div>${escapeHtml(n.texto)}</div>
        ${n.tipo === "dia-sem-aula" && /^\d{4}-\d{2}-\d{2}$/.test(n.data || "") ? `<button type="button" class="link-trocar btn-registrar-aula-esquecida" onclick="registrarAulaDoDiaSemAula('${n.data}')">Registrar uma aula nesse dia</button>` : ""}
        <span class="data-msg">${n.criadoEm ? escapeHtml(n.criadoEm.toDate().toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })) : ""}</span>
      </div>
      <button type="button" class="btn-visto" title="Visto — tirar da lista" aria-label="Visto: tirar a notificação da lista" onclick="dispensarNotificacaoProfessor('${n.id}')">${icone("check")}</button>
    </div>`).join("") : `<p class="vazio">Nenhuma notificação por enquanto. Aqui aparecem as aulas que os alunos marcarem ou cancelarem.</p>`;
}

async function abrirNotificacoesProfessor() {
  renderizarNotificacoesProfessor();
  document.getElementById("modal-notificacoes").classList.remove("modal-oculto");
  const naoLidas = notificacoesProfessorCache.filter((n) => !n.lida);
  if (!naoLidas.length) return;
  const lote = db.batch();
  naoLidas.forEach((n) => lote.update(db.collection("usuarios").doc(professorIdAtual).collection("notificacoes").doc(n.id), { lida: true }));
  try { await lote.commit(); } catch (e) { console.warn("Não foi possível marcar as notificações como lidas:", e); }
}

// Botão "visto": a notificação sai da lista
async function dispensarNotificacaoProfessor(id) {
  notificacoesProfessorCache = notificacoesProfessorCache.filter((n) => n.id !== id); // some na hora
  renderizarNotificacoesProfessor();
  try {
    await db.collection("usuarios").doc(professorIdAtual).collection("notificacoes").doc(id).delete();
  } catch (e) {
    console.warn("Não foi possível tirar a notificação:", e);
  }
}

function fecharNotificacoesProfessor() {
  document.getElementById("modal-notificacoes").classList.add("modal-oculto");
}

// -------------------- "TEM CERTEZA QUE NÃO TEVE AULA HOJE?" --------------------
// No fim de um dia de trabalho sem nenhuma aula na agenda, o sino pergunta se não
// teve aula mesmo — para o professor registrar uma aula que esqueceu de marcar.
// Liga/desliga em Configurações (configuracaoAgenda.avisoDiaSemAula; padrão: ligado).
// "avisoSemAulaVerificadoAte" guarda o último dia já conferido (em qualquer aparelho,
// e também pelo servidor, que manda o mesmo aviso no celular): cada dia é perguntado
// uma vez só, mesmo que o professor tire a notificação da lista.

const HORA_AVISO_SEM_AULA = 20; // a pergunta do dia aparece a partir das 20h
const DIAS_RETROATIVOS_AVISO_SEM_AULA = 3; // ficou dias sem abrir o app: confere até 3 dias para trás
let verificandoDiasSemAula = false;
// Só confere com as aulas e os ajustes de dia já carregados do servidor
let aulasProfessorCarregadas = false;
let overridesAgendaCarregados = false;

function avisoDiaSemAulaLigado() {
  return !configAgendaAtual || configAgendaAtual.avisoDiaSemAula !== false;
}

function somarDiasISO(dataIso, dias) {
  const d = new Date(`${dataIso}T12:00:00`);
  d.setDate(d.getDate() + dias);
  return chaveDataISO(d);
}

// Dia em que o professor atende: pela exceção daquele dia, se houver; senão pela
// grade semanal (de qualquer idioma). Sem grade nenhuma configurada: de segunda a sexta.
function ehDiaDeTrabalho(dataIso) {
  const override = overridesAgendaCache[dataIso];
  if (override) return !override.fechado && (override.blocos || []).length > 0;
  const dia = chaveDiaSemana(dataIso);
  const grades = [configAgendaAtual && configAgendaAtual.disponibilidade,
    ...Object.values((configAgendaAtual && configAgendaAtual.porIdioma) || {}).map((c) => c && c.disponibilidade)].filter(Boolean);
  const algumaGrade = grades.some((g) => Object.values(g).some((blocos) => (blocos || []).length));
  if (!algumaGrade) return !["sab", "dom"].includes(dia);
  return grades.some((g) => (g[dia] || []).length > 0);
}

// Teve aula: qualquer aula do dia que não foi cancelada nem recusada
function teveAulaNoDia(dataIso) {
  return aulasCache.some((a) => a.data === dataIso && a.status !== "cancelada" && a.status !== "recusada");
}

function textoAvisoDiaSemAula(dataIso, hojeIso) {
  return dataIso === hojeIso
    ? "Tem certeza que não teve aula hoje? Nenhuma aula foi registrada. Se esqueceu de marcar, registre na Agenda."
    : `Tem certeza que não teve aula em ${rotuloDiaSemAula(dataIso)}? Nenhuma aula foi registrada. Se esqueceu de marcar, registre na Agenda.`;
}

function rotuloDiaSemAula(dataIso) {
  const nomes = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
  return `${nomes[new Date(`${dataIso}T12:00:00`).getDay()]}, ${formatarDataBR(dataIso).slice(0, 5)}`;
}

async function verificarDiasSemAula() {
  if (verificandoDiasSemAula || !aulasProfessorCarregadas || !overridesAgendaCarregados || !professorIdAtual || !configAgendaAtual || !avisoDiaSemAulaLigado()) return;
  const agora = new Date();
  const hojeIso = dataDeHojeISO();
  const ate = agora.getHours() >= HORA_AVISO_SEM_AULA ? hojeIso : somarDiasISO(hojeIso, -1);
  const ultimo = configAgendaAtual.avisoSemAulaVerificadoAte;
  // Primeira vez: começa por ontem (não pergunta de dias antigos de uma vez)
  let de = ultimo ? somarDiasISO(ultimo, 1) : somarDiasISO(hojeIso, -1);
  const limite = somarDiasISO(hojeIso, -DIAS_RETROATIVOS_AVISO_SEM_AULA);
  if (de < limite) de = limite;
  if (de > ate) return;

  verificandoDiasSemAula = true;
  try {
    const usuario = db.collection("usuarios").doc(professorIdAtual);
    for (let dia = de; dia <= ate; dia = somarDiasISO(dia, 1)) {
      if (!ehDiaDeTrabalho(dia) || teveAulaNoDia(dia)) continue;
      // id fixo: se o servidor já criou o aviso desse dia, este não duplica (e é recusado)
      await usuario.collection("notificacoes").doc(`dia-sem-aula-${dia}`).set({
        tipo: "dia-sem-aula",
        texto: textoAvisoDiaSemAula(dia, hojeIso),
        data: dia,
        lida: false,
        criadoEm: firebase.firestore.FieldValue.serverTimestamp()
      }).catch(() => {});
    }
    await usuario.collection("configuracaoAgenda").doc("dados").set({ avisoSemAulaVerificadoAte: ate }, { merge: true });
    configAgendaAtual = { ...configAgendaAtual, avisoSemAulaVerificadoAte: ate };
  } catch (e) {
    console.warn("Não foi possível conferir os dias sem aula:", e);
  } finally {
    verificandoDiasSemAula = false;
  }
}

function registrarAulaDoDiaSemAula(dataIso) {
  fecharNotificacoesProfessor();
  abrirMarcarAula(null, dataIso);
}

function preencherAvisoDiaSemAula() {
  const chk = document.getElementById("chk-aviso-dia-sem-aula");
  if (chk) chk.checked = avisoDiaSemAulaLigado();
}

async function salvarAvisoDiaSemAula(ligado) {
  const status = document.getElementById("status-aviso-dia-sem-aula");
  try {
    const dados = { avisoDiaSemAula: ligado };
    // Ao religar, não pergunta dos dias em que o aviso estava desligado
    if (ligado) dados.avisoSemAulaVerificadoAte = somarDiasISO(dataDeHojeISO(), -1);
    await db.collection("usuarios").doc(professorIdAtual)
      .collection("configuracaoAgenda").doc("dados").set(dados, { merge: true });
    configAgendaAtual = { ...configAgendaAtual, ...dados };
    status.textContent = ligado ? "Aviso ligado." : "Aviso desligado.";
    setTimeout(() => (status.textContent = ""), 1500);
    if (ligado) verificarDiasSemAula();
  } catch (e) {
    console.error(e);
    preencherAvisoDiaSemAula();
    status.textContent = "Não foi possível salvar agora. Tente novamente.";
  }
}

// Contas criadas antes do índice "codigosProfessor" ainda não têm o código lá — e,
// sem ele, novos alunos não conseguem usar o código. Cria a entrada na primeira
// vez que o professor abre o painel.
async function garantirCodigoNoIndice(uid, codigo) {
  if (!codigo) return;
  try {
    const ref = db.collection("codigosProfessor").doc(codigo);
    const doc = await ref.get();
    if (!doc.exists) {
      await ref.set({ professorId: uid });
    } else if (doc.data().professorId !== uid) {
      console.error("O código", codigo, "está registrado para outra conta.");
    }
  } catch (e) {
    console.warn("Não foi possível registrar o código do professor:", e);
  }
}

// Idiomas que o professor ensina (guardados em usuarios/{uid}.idiomas; contas antigas,
// com o campo único "idioma" ou sem nada, aparecem só com esse idioma / Inglês)
let idiomasAtuaisProfessor = [IDIOMA_PADRAO];

// Idioma do aluno sem app no cadastro: só aparece quando o professor ensina mais de um
function preencherIdiomaSemApp() {
  const seletor = document.getElementById("input-idioma-sem-app");
  if (!seletor) return;
  seletor.innerHTML = idiomasAtuaisProfessor.map((id) => `<option value="${id}">${IDIOMAS[id].nome}</option>`).join("");
  seletor.hidden = idiomasAtuaisProfessor.length < 2;
}

function prepararSeletorIdioma(perfil) {
  idiomasAtuaisProfessor = idiomasDoPerfil(perfil);
  preencherIdiomaSemApp();
  document.getElementById("grupo-idiomas-professor").innerHTML = Object.keys(IDIOMAS).map((id) => `
    <label class="opcao-idioma">
      <input type="checkbox" value="${id}" ${idiomasAtuaisProfessor.includes(id) ? "checked" : ""} onchange="alterarIdiomasProfessor()">
      ${IDIOMAS[id].nome}
    </label>
  `).join("");
}

async function alterarIdiomasProfessor() {
  const marcados = Array.from(document.querySelectorAll("#grupo-idiomas-professor input:checked")).map((c) => c.value);
  if (marcados.length === 0) {
    alert("Deixe pelo menos um idioma marcado.");
    prepararSeletorIdioma({ idiomas: idiomasAtuaisProfessor }); // desfaz o desmarcar
    return;
  }

  const status = document.getElementById("status-idioma");
  try {
    // "idioma" (o primeiro) segue junto pra compatibilidade com o formato antigo
    await db.collection("usuarios").doc(professorIdAtual).update({ idiomas: marcados, idioma: marcados[0] });
    idiomasAtuaisProfessor = marcados;
    preencherIdiomaSemApp();
    renderizarListaAlunos();
    renderizarAlunosSemApp();
    status.textContent = "Salvo!";
    setTimeout(() => (status.textContent = ""), 1500);
  } catch (e) {
    console.error(e);
    prepararSeletorIdioma({ idiomas: idiomasAtuaisProfessor });
    alert("Não foi possível salvar os idiomas agora. Tente novamente em instantes.");
  }
}

// Anotações privadas do professor sobre os dias e as aulas da agenda.
// Doc id = "AAAA-MM-DD" (anotação do dia) ou o id da aula (anotação da aula).
function escutarAnotacoesAgenda(uid) {
  db.collection("usuarios").doc(uid).collection("anotacoesAgenda")
    .onSnapshot(
      (snap) => {
        anotacoesAgendaCache = {};
        snap.docs.forEach((d) => { anotacoesAgendaCache[d.id] = d.data(); });
        montarCalendarioProfessor();
        renderizarHojeProfessor();
      },
      (erro) => console.warn("Não foi possível carregar as anotações da agenda:", erro)
    );
}

// Exceções pontuais de disponibilidade (fechar um dia, ou ajustar o horário
// só dele) — além da grade semanal recorrente configurada acima.
function escutarOverridesAgenda(uid) {
  db.collection("usuarios").doc(uid).collection("agendaOverrides")
    .onSnapshot(
      (snap) => {
        overridesAgendaCache = {};
        snap.docs.forEach((d) => { overridesAgendaCache[d.id] = d.data(); });
        if (!snap.metadata.fromCache) { overridesAgendaCarregados = true; verificarDiasSemAula(); }
        montarCalendarioProfessor();
      },
      (erro) => console.warn("Não foi possível carregar as exceções de disponibilidade:", erro)
    );
}

function garantirEstado(alunoId) {
  if (!estadoAlunos[alunoId]) {
    estadoAlunos[alunoId] = {
      aberto: false,
      abaAtiva: "sala",              // sala | recados | relatorio | aulas | vocabulario
      letraSelecionada: "TODAS",
      idiomaFiltro: null,            // idioma do vocabulário em exibição (só importa se o aluno estuda mais de um)
      palavras: [],
      mensagens: [],
      relatorios: [],
      linkAula: null,                // {url, professorId} do doc salaDeAula/link
      documentosAula: [],
      notasDocumentoAbertas: new Set(), // ids dos documentos com o bloco de anotações aberto
      buscaDocumentos: "",
      paginaDocumentos: 1,
      unsubPalavras: null,
      unsubMensagens: null,
      unsubRelatorios: null,
      unsubLinkAula: null,
      unsubDocumentosAula: null,
      letrasVistas: null,            // {A: Timestamp, B: Timestamp, ...} última vez que cada letra foi aberta
      temNovidade: false,
      letrasNovas: new Set(),
      mensagemEmEdicaoId: null,
      idiomaNovaPalavra: null,       // idioma escolhido no formulário "Adicionar palavra" do professor
      salvandoPalavra: false,
      statusNovaPalavra: ""
    };
  }
  return estadoAlunos[alunoId];
}

// -------------------- LISTA DE ALUNOS --------------------

// Desliga os listeners e apaga o estado em memória de alunos que não aparecem
// mais na lista (ex: o professor removeu o vínculo) — sem isso, o listener de
// palavras continuaria registrado apontando pra um aluno que o professor não
// tem mais permissão de ler, sem nenhum efeito além de ficar ocupando memória.
function limparEstadosDeAlunosRemovidos(idsAtuais) {
  const idsAtuaisSet = new Set(idsAtuais);
  Object.keys(estadoAlunos).forEach((alunoId) => {
    if (idsAtuaisSet.has(alunoId)) return;
    desativarListenersDetalheAluno(alunoId);
    const estado = estadoAlunos[alunoId];
    if (estado.unsubPalavras) estado.unsubPalavras();
    delete estadoAlunos[alunoId];
  });
}

function carregarAlunos(professorId) {
  db.collection("usuarios")
    .where("tipo", "==", "aluno")
    .where("professorId", "==", professorId)
    .onSnapshot(async (snapshot) => {
      if (snapshot.empty) {
        alunosCache = [];
        limparEstadosDeAlunosRemovidos([]);
        sincronizarConversas();
        document.getElementById("lista-alunos").innerHTML =
          `<p class="vazio">Nenhum aluno vinculado ainda. Compartilhe seu código acima.</p>`;
        return;
      }

      alunosCache = ordenarPorNome(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })));
      limparEstadosDeAlunosRemovidos(alunosCache.map((a) => a.id));
      sincronizarConversas();

      for (const aluno of alunosCache) {
        const estado = garantirEstado(aluno.id);

        // Busca (uma única vez) as letras já vistas desse aluno
        if (estado.letrasVistas === null) {
          await carregarLetrasVistas(aluno.id);
        }

        // Mantém um listener sempre ativo nas palavras de cada aluno vinculado,
        // para o destaque de novidade funcionar em tempo real, mesmo com o bloco fechado.
        if (!estado.unsubPalavras) {
          estado.unsubPalavras = db.collection("usuarios").doc(aluno.id).collection("palavras")
            .orderBy("palavraEn")
            .onSnapshot((snap) => {
              estado.palavras = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
              calcularNovidades(aluno.id);
              renderizarListaAlunos();
            });
        }
      }

      renderizarListaAlunos();
    }, (erro) => {
      // Sem isso, uma falha aqui (ex: regras do Firestore desatualizadas) deixava a
      // lista de alunos simplesmente vazia, sem nenhuma pista do que aconteceu —
      // de longe o jeito mais confuso de "sumir" com os alunos vinculados.
      console.error("Não foi possível carregar os alunos vinculados:", erro);
      document.getElementById("lista-alunos").innerHTML =
        `<p class="vazio">Não foi possível carregar seus alunos agora (erro: ${escapeHtml(erro.code || erro.message)}). Recarregue a página; se persistir, confira se as regras do Firestore estão publicadas.</p>`;
    });
}

async function carregarLetrasVistas(alunoId) {
  const estado = estadoAlunos[alunoId];
  const ref = db.collection("usuarios").doc(professorIdAtual).collection("visualizacoes").doc(alunoId);
  const visSnap = await ref.get();

  if (visSnap.exists && visSnap.data().letras) {
    estado.letrasVistas = visSnap.data().letras;
  } else {
    // Primeira vez que esse aluno passa pelo sistema de novidades: grava "agora" em
    // todas as letras, como marco inicial, para não marcar palavras antigas como novas.
    const agora = firebase.firestore.Timestamp.now();
    const letras = {};
    [...LETRAS_A_Z, "#"].forEach((l) => { letras[l] = agora; });
    await ref.set({ letras });
    estado.letrasVistas = letras;
  }
  calcularNovidades(alunoId);
}

// Marca uma letra específica como vista agora — some o destaque só dela
async function marcarLetraComoVista(alunoId, letra) {
  const estado = estadoAlunos[alunoId];
  const agora = firebase.firestore.Timestamp.now();

  estado.letrasVistas[letra] = agora;
  estado.letrasNovas.delete(letra);
  estado.temNovidade = estado.letrasNovas.size > 0;

  await db.collection("usuarios").doc(professorIdAtual).collection("visualizacoes")
    // FieldPath explícito: a letra "#" não é aceita num caminho "letras.#" em texto
    .doc(alunoId).update(new firebase.firestore.FieldPath("letras", letra), agora);
}

// Verifica, letra por letra, quais têm palavra criada depois da última vez que foi vista
function calcularNovidades(alunoId) {
  const estado = estadoAlunos[alunoId];
  if (!estado.letrasVistas) return;

  const letrasNovas = new Set();

  estado.palavras.forEach((p) => {
    if (p.adicionadaPor === professorIdAtual) return; // o próprio professor adicionou: não é novidade
    const letra = letraInicial(p.palavraEn);
    const vistoEm = estado.letrasVistas[letra];
    if (!vistoEm || (p.criadoEm && p.criadoEm.toMillis() > vistoEm.toMillis())) {
      letrasNovas.add(letra);
    }
  });

  estado.letrasNovas = letrasNovas;
  estado.temNovidade = letrasNovas.size > 0;
}

const DIAS_INATIVIDADE = 7;

// Calcula e desenha o resumo da turma: total de alunos, total de palavras,
// aluno mais ativo e quem está sem adicionar palavra há mais de X dias.
function renderizarVisaoGeralTurma() {
  const container = document.getElementById("visao-geral-turma");
  if (!container) return;

  if (alunosCache.length === 0) {
    container.innerHTML = `<p class="vazio">Vincule alunos para ver o resumo da turma aqui.</p>`;
    return;
  }

  const agora = Date.now();
  const limiteInatividadeMs = DIAS_INATIVIDADE * 24 * 60 * 60 * 1000;

  let totalPalavras = 0;
  let maisAtivo = null;
  const inativos = [];
  const idioma = idiomaAtivoProfessor;
  const palavrasDe = (estado) => idioma ? estado.palavras.filter((p) => idiomaDaPalavra(p) === idioma) : estado.palavras;
  // Com um idioma escolhido, a turma é quem estuda esse idioma (tem palavras ou aulas nele)
  const turma = idioma
    ? alunosCache.filter((aluno) => palavrasDe(garantirEstado(aluno.id)).length > 0 ||
        aulasCache.some((a) => a.alunoId === aluno.id && aulaDoIdioma(a, idioma)))
    : alunosCache;

  turma.forEach((aluno) => {
    const estado = garantirEstado(aluno.id);
    const palavras = palavrasDe(estado);
    totalPalavras += palavras.length;

    let ultimaAtividadeMs = null;
    palavras.forEach((p) => {
      if (p.criadoEm) {
        const ms = p.criadoEm.toMillis();
        if (!ultimaAtividadeMs || ms > ultimaAtividadeMs) ultimaAtividadeMs = ms;
      }
    });

    if (!ultimaAtividadeMs || (agora - ultimaAtividadeMs) > limiteInatividadeMs) {
      inativos.push(aluno.nome);
    }

    if (!maisAtivo || palavras.length > maisAtivo.qtd) {
      maisAtivo = { nome: aluno.nome, qtd: palavras.length };
    }
  });
  const deIdioma = idioma ? ` de ${IDIOMAS[idioma].nome}` : "";

  container.innerHTML = `
    <div class="visao-geral-cartoes">
      <div class="cartao-metrica">
        <div class="metrica-numero">${turma.length}</div>
        <div class="metrica-label">${turma.length === 1 ? "aluno" : "alunos"}${deIdioma || (turma.length === 1 ? " vinculado" : " vinculados")}</div>
      </div>
      <div class="cartao-metrica">
        <div class="metrica-numero">${totalPalavras}</div>
        <div class="metrica-label">${totalPalavras === 1 ? "palavra" : "palavras"}${deIdioma || " no total"}</div>
      </div>
      ${turma.length > 1 ? `
        <div class="cartao-metrica">
          <div class="metrica-numero metrica-numero-nome">${maisAtivo && maisAtivo.qtd > 0 ? escapeHtml(maisAtivo.nome) : "—"}</div>
          <div class="metrica-label">aluno mais ativo</div>
        </div>
      ` : ""}
    </div>
    ${inativos.length > 0 ? `
      <div class="aviso-inativos">
        ${icone("triangle-alert")} Sem palavra nova há mais de ${DIAS_INATIVIDADE} dias: ${inativos.map(escapeHtml).join(", ")}
      </div>
    ` : ""}
  `;
}

function renderizarListaAlunos() {
  renderizarVisaoGeralTurma();
  montarCalendarioProfessor();

  // A lista é redesenhada a cada atualização em tempo real (palavra nova de qualquer
  // aluno, aula marcada...) — preserva o recado/relatório que estiver sendo digitado
  const lista = document.getElementById("lista-alunos");
  redesenharPreservandoCampos(lista, () => desenharListaAlunos(lista));
  renderizarSalaProfessor(); // os nomes dos alunos aparecem em "quem vê" e no Banco de dados
}

function desenharListaAlunos(lista) {
  lista.innerHTML = "";

  alunosCache.forEach((aluno) => {
    const estado = garantirEstado(aluno.id);

    const bloco = document.createElement("div");
    bloco.className = "aluno-bloco";

    const header = document.createElement("div");
    header.className = "item-aluno" + (estado.aberto ? " aberto" : "");
    header.innerHTML = `
      <span class="avatar-aluno" aria-hidden="true">${escapeHtml(iniciaisDoNome(aluno.nome))}</span>
      <span class="nome-aluno">
        ${escapeHtml(aluno.nome)}
        ${estado.temNovidade ? '<span class="badge-novidade" title="Tem palavra nova"></span>' : ""}
      </span>
      <span class="cabecalho-direita">
        <span class="contagem">${estado.palavras.length} palavra(s)</span>
        <button class="btn-remover-aluno" type="button" title="Remover aluno" onclick="event.stopPropagation(); removerAlunoDoProfessor('${aluno.id}')">${icone("x")}</button>
        <span class="seta-expandir">▾</span>
      </span>
    `;
    header.onclick = () => alternarAluno(aluno.id);
    bloco.appendChild(header);

    if (estado.aberto) {
      const detalhe = document.createElement("div");
      detalhe.className = "detalhe-aluno-inline";
      detalhe.innerHTML = montarHtmlDetalheAluno(aluno.id);
      bloco.appendChild(detalhe);
    }

    lista.appendChild(bloco);
  });
}

// Desvincula o aluno (zera o professorId dele) — o aluno continua com a conta e
// o vocabulário dele intactos, só perde o vínculo com este professor e
// precisaria do código de novo pra se reconectar. Não apaga histórico de aulas.
async function removerAlunoDoProfessor(alunoId) {
  const aluno = alunosCache.find((a) => a.id === alunoId);
  const nome = aluno ? aluno.nome : "esse aluno";
  if (!(await confirmar(`Remover ${nome} da sua lista de alunos?\n\nVocê deixa de ver o vocabulário, recados e relatórios dele(a). O aluno mantém a conta e precisaria digitar seu código de novo pra se vincular novamente.`, { botao: "Remover aluno", perigo: true }))) return;

  try {
    await db.collection("usuarios").doc(alunoId).update({ professorId: firebase.firestore.FieldValue.delete() });
  } catch (e) {
    alert("Não foi possível remover esse aluno agora. Tente novamente em instantes.");
    console.error(e);
  }
}

// Ordem alfabética, sem diferença entre maiúsculas e minúsculas nem acentos
// (o Firestore ordena "Zé" antes de "ana" e "Álvaro" depois de "Zé")
function ordenarPorNome(lista) {
  return lista.sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR", { sensitivity: "base" }));
}

// -------------------- ABRIR / FECHAR (ACORDEÃO) --------------------

// Um aluno aberto de cada vez: abrir outro fecha o que estava aberto
async function alternarAluno(alunoId) {
  const estado = garantirEstado(alunoId);
  estado.aberto = !estado.aberto;

  if (estado.aberto) {
    Object.keys(estadoAlunos).forEach((outroId) => {
      if (outroId === alunoId || !estadoAlunos[outroId].aberto) return;
      estadoAlunos[outroId].aberto = false;
      desativarListenersDetalheAluno(outroId);
    });
    ativarListenersDetalheAluno(alunoId);
  } else {
    desativarListenersDetalheAluno(alunoId);
  }

  renderizarListaAlunos();
}

function ativarListenersDetalheAluno(alunoId) {
  const estado = estadoAlunos[alunoId];

  if (!estado.unsubMensagens) {
    estado.unsubMensagens = db.collection("usuarios").doc(alunoId).collection("mensagens")
      .orderBy("criadoEm", "desc")
      .onSnapshot((snap) => {
        estado.mensagens = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (estado.aberto) renderizarListaAlunos();
      });
  }

  if (!estado.unsubRelatorios) {
    estado.unsubRelatorios = db.collection("usuarios").doc(alunoId).collection("relatorios")
      .orderBy("criadoEm", "desc")
      .onSnapshot((snap) => {
        estado.relatorios = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (estado.aberto) renderizarListaAlunos();
      });
  }

  const salaRef = db.collection("usuarios").doc(alunoId);
  if (!estado.unsubLinkAula) {
    estado.unsubLinkAula = salaRef.collection("salaDeAula").doc("link")
      .onSnapshot((snap) => {
        estado.linkAula = snap.exists ? snap.data() : null;
        if (estado.aberto) renderizarListaAlunos();
      });
  }

  if (!estado.unsubDocumentosAula) {
    estado.unsubDocumentosAula = salaRef.collection("documentosAula")
      .orderBy("criadoEm", "desc")
      .onSnapshot((snap) => {
        estado.documentosAula = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (estado.aberto) renderizarListaAlunos();
      });
  }
}

function desativarListenersDetalheAluno(alunoId) {
  const estado = estadoAlunos[alunoId];
  if (estado.unsubMensagens) { estado.unsubMensagens(); estado.unsubMensagens = null; }
  if (estado.unsubRelatorios) { estado.unsubRelatorios(); estado.unsubRelatorios = null; }
  if (estado.unsubLinkAula) { estado.unsubLinkAula(); estado.unsubLinkAula = null; }
  if (estado.unsubDocumentosAula) { estado.unsubDocumentosAula(); estado.unsubDocumentosAula = null; }
  if (estado.unsubChecklist) { estado.unsubChecklist(); estado.unsubChecklist = null; estado.checklistFeito = null; }
}

// -------------------- DETALHE DO ALUNO (ABAS) --------------------

function montarHtmlDetalheAluno(alunoId) {
  const estado = estadoAlunos[alunoId];

  const abas = `
    <div class="abas-detalhe">
      <button class="aba-detalhe ${estado.abaAtiva === "sala" ? "ativa" : ""}"
        onclick="mudarAbaAluno('${alunoId}','sala')">Sala de aula</button>
      <button class="aba-detalhe ${estado.abaAtiva === "recados" ? "ativa" : ""}"
        onclick="mudarAbaAluno('${alunoId}','recados')">Recados</button>
      <button class="aba-detalhe ${estado.abaAtiva === "relatorio" ? "ativa" : ""}"
        onclick="mudarAbaAluno('${alunoId}','relatorio')">Relatório de aulas</button>
      <button class="aba-detalhe ${estado.abaAtiva === "aulas" ? "ativa" : ""}"
        onclick="mudarAbaAluno('${alunoId}','aulas')">Aulas marcadas</button>
      <button class="aba-detalhe ${estado.abaAtiva === "checklist" ? "ativa" : ""}"
        onclick="mudarAbaAluno('${alunoId}','checklist')">Checklist</button>
      <button class="aba-detalhe aba-conversa" onclick="abrirConversa('${alunoId}')">${icone("message-circle")} Conversa${naoLidasDaConversa(alunoId) ? ` <span class="contador-pedidos">${naoLidasDaConversa(alunoId)}</span>` : ""}</button>
      <button class="aba-detalhe ${estado.abaAtiva === "vocabulario" ? "ativa" : ""}"
        onclick="mudarAbaAluno('${alunoId}','vocabulario')">Vocabulário</button>
    </div>
  `;

  let conteudo;
  if (estado.abaAtiva === "recados") conteudo = montarAbaRecados(alunoId);
  else if (estado.abaAtiva === "relatorio") conteudo = montarAbaRelatorio(alunoId);
  else if (estado.abaAtiva === "aulas") conteudo = montarAbaAulas(alunoId);
  else if (estado.abaAtiva === "sala") conteudo = montarAbaSalaDeAula(alunoId);
  else if (estado.abaAtiva === "checklist") conteudo = montarAbaChecklist(alunoId);
  else conteudo = montarAbaVocabulario(alunoId);

  return montarContatoAluno(alunoId) + montarPlanoAluno(alunoId) + montarRelatorioMensal(alunoId) + abas + conteudo;
}

// -------------------- PLANO DO ALUNO (aulas por semana e reposições) --------------------

// Um plano por idioma que o professor ensina: cada idioma tem as próprias aulas
// por semana e os próprios créditos de reposição
function planoNoIdioma(aluno, idioma) {
  return planoDoAluno(aluno, professorIdAtual, idioma, idiomasAtuaisProfessor[0]);
}

function montarPlanoAluno(alunoId) {
  const aluno = alunosCache.find((a) => a.id === alunoId);
  if (!aluno) return "";
  const aulasDoAluno = aulasCache.filter((a) => a.alunoId === alunoId);
  const varios = idiomasAtuaisProfessor.length > 1;
  // Com um idioma escolhido no topo do painel, só o plano desse idioma
  const idiomasDoPlano = idiomaAtivoProfessor ? [idiomaAtivoProfessor] : idiomasAtuaisProfessor;
  const linhas = idiomasDoPlano.map((idioma) => {
    const plano = planoNoIdioma(aluno, idioma);
    const usadas = reposicoesUsadas(aulasDoAluno, professorIdAtual, idioma);
    const minutosUsados = minutosReposicaoUsados(aulasDoAluno, professorIdAtual, idioma);
    const nestaSemana = aulasNaSemana(aulasDoAluno, professorIdAtual, dataDeHojeISO(), idioma);
    const opcoes = [0, 1, 2, 3, 4, 5, 6, 7].map((n) =>
      `<option value="${n}" ${n === plano.aulasPorSemana ? "selected" : ""}>${n === 0 ? "Sem limite" : n}</option>`).join("");
    return `
      <div class="plano-idioma" data-idioma="${idioma}">
        ${varios ? `<span class="badge-idioma" style="background:${IDIOMAS[idioma].cor}">${IDIOMAS[idioma].nome}</span>` : ""}
        <div class="campos-plano-idioma">
          <label class="campo-plano">Aulas por semana
            <select onchange="definirAulasPorSemana('${alunoId}', '${idioma}', this.value)">${opcoes}</select>
          </label>
          ${montarControleReposicao(alunoId, idioma)}
        </div>
        <p class="dica-plano">Nesta semana: ${nestaSemana}${plano.aulasPorSemana ? ` de ${plano.aulasPorSemana}` : ""} aula${nestaSemana === 1 ? "" : "s"} do plano · ${usadas} reposiç${usadas === 1 ? "ão" : "ões"} (${formatarMinutos(minutosUsados)}) usada${usadas === 1 ? "" : "s"}.</p>
      </div>`;
  }).join("");
  return `
    <div class="plano-aluno">
      ${linhas}
      <p class="dica-plano">A reposição é contada em minutos${varios ? ", por idioma" : ""}: a cada 60 min, o aluno ganha 1 crédito para marcar uma aula extra como reposição. Uma aula de reposição desconta a duração dela; numa aula esticada (ex: 1h15), desconte só os minutos a mais.</p>
    </div>`;
}

async function salvarPlanoAluno(alunoId, idioma, mudancas) {
  const aluno = alunosCache.find((a) => a.id === alunoId);
  if (!aluno) return false;
  const plano = planoComMudanca(aluno, professorIdAtual, idiomasAtuaisProfessor, idioma, mudancas);
  try {
    await db.collection("usuarios").doc(alunoId).update({ plano });
    return true;
  } catch (e) {
    console.error(e);
    alert(mensagemErroGravacao(e, "Não foi possível salvar o plano do aluno."));
    renderizarListaAlunos();
    return false;
  }
}

function definirAulasPorSemana(alunoId, idioma, valor) {
  salvarPlanoAluno(alunoId, idioma, { aulasPorSemana: Math.max(0, Math.min(14, parseInt(valor, 10) || 0)) });
}

// Saldo de reposição de um aluno (do app ou sem app), em minutos: −1h / +1h e um
// campo para descontar ou dar minutos avulsos (ex: a aula foi 15 min mais longa)
function montarControleReposicao(alunoId, idioma) {
  const { saldo } = creditosDoAluno(alunoId, idioma);
  const campo = `min-reposicao-${alunoId}-${idioma}`;
  return `
    <div class="campo-plano campo-reposicao-minutos">
      <span>Reposição disponível</span>
      <div class="contador-reposicoes">
        <button type="button" class="btn-contador" aria-label="Tirar 1 hora de reposição" onclick="ajustarMinutosReposicao('${alunoId}', '${idioma}', -${MINUTOS_POR_CREDITO})" ${saldo === 0 ? "disabled" : ""}>−1h</button>
        <strong class="saldo-reposicoes">${formatarMinutos(saldo)}</strong>
        <button type="button" class="btn-contador" aria-label="Dar 1 hora de reposição" onclick="ajustarMinutosReposicao('${alunoId}', '${idioma}', ${MINUTOS_POR_CREDITO})">+1h</button>
      </div>
      <span class="creditos-reposicao" title="A cada 60 min de reposição, 1 crédito para marcar uma aula extra">= ${creditosDeReposicao(saldo)} ${creditosDeReposicao(saldo) === 1 ? "crédito" : "créditos"}${saldo % MINUTOS_POR_CREDITO ? ` · faltam ${faltaParaProximoCredito(saldo)} para o próximo` : ""}</span>
      <div class="minutos-reposicao">
        <input type="text" inputmode="numeric" id="${campo}" maxlength="3" placeholder="min" aria-label="Minutos de reposição">
        <button type="button" class="btn btn-secundario btn-mini" onclick="ajustarMinutosDoCampo('${alunoId}', '${idioma}', -1)" ${saldo === 0 ? "disabled" : ""}>Descontar</button>
        <button type="button" class="btn btn-secundario btn-mini" onclick="ajustarMinutosDoCampo('${alunoId}', '${idioma}', 1)">Dar</button>
      </div>
    </div>`;
}

function ajustarMinutosDoCampo(alunoId, idioma, sinal) {
  const campo = document.getElementById(`min-reposicao-${alunoId}-${idioma}`);
  const minutos = parseInt((campo && campo.value) || "", 10);
  if (!minutos || minutos < 1 || minutos > 600) { avisar("Digite os minutos (de 1 a 600), ex: 15."); return; }
  ajustarMinutosReposicao(alunoId, idioma, sinal * minutos).then((ok) => {
    const atual = document.getElementById(`min-reposicao-${alunoId}-${idioma}`); // a tela foi redesenhada
    if (ok && atual) atual.value = "";
  });
}

// Muda o saldo em "delta" minutos (nunca abaixo de zero). Os minutos concedidos são
// guardados em total; o saldo é esse total menos a duração das reposições marcadas/feitas.
async function ajustarMinutosReposicao(alunoId, idioma, delta) {
  const { usadas, saldo } = creditosDoAluno(alunoId, idioma);
  const novoSaldo = Math.max(0, saldo + delta);
  if (novoSaldo === saldo) return false;
  const lote = db.batch();
  gravarReposicoesConcedidas(lote, alunoId, idioma, usadas + novoSaldo);
  if (alunosCache.some((a) => a.id === alunoId)) {
    const nome = IDIOMAS[idioma].nome;
    const texto = delta > 0
      ? `Você recebeu ${formatarMinutos(novoSaldo - saldo)} de reposição de ${nome}. Agora tem ${formatarCreditos(novoSaldo)}: cada crédito marca uma aula extra de ${nome}.`
      : `Foram descontados ${formatarMinutos(saldo - novoSaldo)} da sua reposição de ${nome}. Agora tem ${formatarCreditos(novoSaldo)}.`;
    lote.set(db.collection("usuarios").doc(alunoId).collection("notificacoes").doc(), notificacaoParaAluno("credito-reposicao", texto, idioma));
  }
  try {
    await lote.commit();
    return true;
  } catch (e) {
    console.error(e);
    alert(mensagemErroGravacao(e, "Não foi possível salvar a reposição."));
    return false;
  }
}

// Linha de contato do aluno (telefone/e-mail que ele preencheu no perfil)
function montarContatoAluno(alunoId) {
  const aluno = alunosCache.find((a) => a.id === alunoId);
  if (!aluno) return "";
  const email = aluno.emailContato || aluno.email || "";
  const partes = [];
  if (aluno.telefone) {
    const link = linkWhatsapp(aluno.telefone, `Olá ${aluno.nome}! Tudo bem?`);
    partes.push(`<span>${escapeHtml(aluno.telefone)}${link ? ` — <a href="${link}" target="_blank" rel="noopener">Chamar no WhatsApp</a>` : ""}</span>`);
  } else {
    partes.push(`<span>Telefone não informado pelo aluno</span>`);
  }
  if (email) partes.push(`<span>${escapeHtml(email)}</span>`);
  return `<div class="contato-aluno">${partes.join("")}</div>`;
}

function mudarAbaAluno(alunoId, aba) {
  estadoAlunos[alunoId].abaAtiva = aba;
  renderizarListaAlunos();
}

// -------------------- ABA: VOCABULÁRIO (abecedário) --------------------

function montarAbaVocabulario(alunoId) {
  const estado = estadoAlunos[alunoId];

  // Se o aluno estuda mais de um idioma, o professor vê um idioma de cada vez
  const idiomasDoAluno = Object.keys(IDIOMAS).filter((id) => estado.palavras.some((p) => idiomaDaPalavra(p) === id));
  const preferido = idiomaAtivoProfessor && idiomasDoAluno.includes(idiomaAtivoProfessor) ? idiomaAtivoProfessor : estado.idiomaFiltro;
  const idiomaEmExibicao = idiomasDoAluno.includes(preferido) ? preferido : idiomasDoAluno[0];
  const palavrasVisiveis = idiomasDoAluno.length > 1
    ? estado.palavras.filter((p) => idiomaDaPalavra(p) === idiomaEmExibicao)
    : estado.palavras;
  const seletorIdioma = idiomasDoAluno.length > 1 ? `
    <div class="filtro-idioma-aluno">
      <label for="filtro-idioma-${alunoId}">Idioma:</label>
      <select id="filtro-idioma-${alunoId}" onchange="trocarIdiomaFiltroAluno('${alunoId}', this.value)">
        ${idiomasDoAluno.map((id) => `<option value="${id}" ${id === idiomaEmExibicao ? "selected" : ""}>${IDIOMAS[id].nome}</option>`).join("")}
      </select>
    </div>
  ` : "";

  const contagemPorLetra = {};
  palavrasVisiveis.forEach((p) => {
    const letra = letraInicial(p.palavraEn);
    contagemPorLetra[letra] = (contagemPorLetra[letra] || 0) + 1;
  });

  // "#" (palavras que não começam com A–Z, ex: japonês/mandarim) só aparece se existir alguma
  const letrasDoIndice = contagemPorLetra["#"] ? [...LETRAS_A_Z, "#"] : LETRAS_A_Z;
  const letrasHtml = letrasDoIndice.map((letra) => {
    const qtd = contagemPorLetra[letra] || 0;
    let classe = "letra-tab-mini";
    if (estado.letraSelecionada === letra) classe += " ativa";
    if (qtd === 0) classe += " vazia";
    const temNovidadeLetra = estado.letrasNovas.has(letra);
    return `
      <button class="${classe}" ${qtd === 0 ? "disabled" : ""} onclick="selecionarLetraAluno('${alunoId}','${letra}')">
        ${letra}${qtd > 0 ? `<span class="contagem-letra-mini">${qtd}</span>` : ""}
        ${temNovidadeLetra ? '<span class="badge-novidade-letra"></span>' : ""}
      </button>
    `;
  }).join("");

  let listaPalavras;
  if (estado.letraSelecionada === "TODAS") {
    listaPalavras = `<p class="vazio">Selecione uma letra acima para ver as palavras.</p>`;
  } else {
    const filtradas = palavrasVisiveis.filter((p) => letraInicial(p.palavraEn) === estado.letraSelecionada);
    if (filtradas.length === 0) {
      listaPalavras = `<p class="vazio">Nenhuma palavra com essa letra ainda.</p>`;
    } else {
      listaPalavras = `<div class="grade-cartoes">` + filtradas.map((p) => {
        const frases = p.frasesExemplo && p.frasesExemplo.length > 0
          ? p.frasesExemplo.map((f) => {
              const en = typeof f === "string" ? f : f.en;
              const pt = typeof f === "string" ? "" : f.pt;
              return `<div class="frase-exemplo">"${escapeHtml(en)}"${pt ? `<br><span class="frase-traducao">${escapeHtml(pt)}</span>` : ""}</div>`;
            }).join("")
          : "";
        const minha = p.adicionadaPor === professorIdAtual;
        return `
          <div class="cartao-palavra">
            ${minha ? `<button class="btn-remover-palavra-professor" type="button" title="Remover palavra" aria-label="Remover a palavra ${escapeHtml(p.palavraEn)}" onclick="removerPalavraDoAluno('${alunoId}','${p.id}')">${icone("x")}</button>` : ""}
            <div class="palavra-en">${escapeHtml(p.palavraEn)}</div>
            <div class="palavra-pt">${escapeHtml(p.traducaoPt)}</div>
            ${minha ? `<span class="selo-palavra-professor">Adicionada por você</span>` : ""}
            ${frases}
          </div>
        `;
      }).join("") + `</div>`;
    }
  }

  return `${montarFormularioPalavraProfessor(alunoId, idiomaEmExibicao)}${seletorIdioma}<div class="indice-letras-mini">${letrasHtml}</div>${listaPalavras}`;
}

// -------------------- PALAVRAS ADICIONADAS PELO PROFESSOR --------------------
// Para o aluno que não tem o costume de adicionar palavras: o professor adiciona no
// vocabulário dele, com as frases de exemplo da IA, como se o aluno tivesse
// adicionado. A palavra fica marcada como do professor, que pode removê-la.

// Idioma da palavra nova: o escolhido no formulário, senão o do topo do painel, senão
// o vocabulário em exibição, senão o primeiro idioma do professor
function idiomaNovaPalavra(alunoId, idiomaEmExibicao) {
  const estado = estadoAlunos[alunoId];
  return [estado.idiomaNovaPalavra, idiomaAtivoProfessor, idiomaEmExibicao, idiomasAtuaisProfessor[0]]
    .find((id) => id && idiomasAtuaisProfessor.includes(id)) || idiomasAtuaisProfessor[0];
}

function montarFormularioPalavraProfessor(alunoId, idiomaEmExibicao) {
  const estado = estadoAlunos[alunoId];
  const idioma = idiomaNovaPalavra(alunoId, idiomaEmExibicao);
  const seletor = idiomasAtuaisProfessor.length > 1 ? `
      <select title="Idioma da palavra" onchange="estadoAlunos['${alunoId}'].idiomaNovaPalavra = this.value; renderizarListaAlunos()">
        ${idiomasAtuaisProfessor.map((id) => `<option value="${id}" ${id === idioma ? "selected" : ""}>${IDIOMAS[id].nome}</option>`).join("")}
      </select>` : "";
  return `
    <form class="form-palavra-professor" onsubmit="event.preventDefault(); adicionarPalavraParaAluno('${alunoId}')">
      <div class="linha-sala">
        <input type="text" id="nova-palavra-${alunoId}" maxlength="60" placeholder="Palavra em ${IDIOMAS[idioma].nome.toLowerCase()} (ex: ${escapeHtml(IDIOMAS[idioma].exemplo.split(" / ")[0])})">
        <input type="text" id="nova-traducao-${alunoId}" maxlength="60" placeholder="Tradução (ex: maçã)">
        ${seletor}
        <button type="submit" class="btn btn-primario" ${estado.salvandoPalavra ? "disabled" : ""}>${estado.salvandoPalavra ? "Adicionando..." : "Adicionar palavra"}</button>
      </div>
      <p class="status-msg">${escapeHtml(estado.statusNovaPalavra || "")}</p>
    </form>`;
}

function avisoNovaPalavra(alunoId, texto) {
  estadoAlunos[alunoId].statusNovaPalavra = texto;
  renderizarListaAlunos();
}

async function adicionarPalavraParaAluno(alunoId) {
  const estado = estadoAlunos[alunoId];
  if (estado.salvandoPalavra) return;
  const campoPalavra = document.getElementById(`nova-palavra-${alunoId}`);
  const campoTraducao = document.getElementById(`nova-traducao-${alunoId}`);
  const palavra = (campoPalavra ? campoPalavra.value : "").trim();
  const traducao = (campoTraducao ? campoTraducao.value : "").trim();
  if (!palavra || !traducao) { avisoNovaPalavra(alunoId, "Escreva a palavra e a tradução."); return; }
  const idiomasDoAluno = Object.keys(IDIOMAS).filter((id) => estado.palavras.some((p) => idiomaDaPalavra(p) === id));
  const idioma = idiomaNovaPalavra(alunoId, idiomasDoAluno.includes(estado.idiomaFiltro) ? estado.idiomaFiltro : idiomasDoAluno[0]);
  if (estado.palavras.some((p) => idiomaDaPalavra(p) === idioma && p.palavraEn.trim().toLowerCase() === palavra.toLowerCase())) {
    avisoNovaPalavra(alunoId, `"${palavra}" já está no vocabulário do aluno.`);
    return;
  }

  estado.salvandoPalavra = true;
  avisoNovaPalavra(alunoId, "Gerando as frases de exemplo...");
  // As frases vêm antes de gravar: o aluno já recebe a palavra completa
  const frases = await pedirFrasesDaIA(palavra, traducao, idioma);
  const dados = {
    palavraEn: palavra, traducaoPt: traducao, idioma, adicionadaPor: professorIdAtual,
    criadoEm: firebase.firestore.FieldValue.serverTimestamp(), ...frases
  };
  if (!frases.falhaAoGerarFrases && !frases.traducoesSugeridas.length) delete dados.traducoesSugeridas;
  try {
    await db.collection("usuarios").doc(alunoId).collection("palavras").add(dados);
  } catch (e) {
    console.error(e);
    estado.salvandoPalavra = false;
    avisoNovaPalavra(alunoId, mensagemErroGravacao(e, "Não foi possível adicionar a palavra.").replace(/\n+/g, " "));
    return;
  }
  db.collection("usuarios").doc(alunoId).collection("notificacoes")
    .add(notificacaoParaAluno("palavra-adicionada", `Seu professor adicionou a palavra "${palavra}" (${traducao}) ao seu vocabulário de ${IDIOMAS[idioma].nome}.`.slice(0, 300), idioma))
    .catch((e) => console.warn("Não foi possível avisar o aluno da palavra nova:", e));

  estado.salvandoPalavra = false;
  estado.idiomaFiltro = idioma;
  estado.letraSelecionada = letraInicial(palavra); // mostra a palavra recém-adicionada
  estado.statusNovaPalavra = frases.falhaAoGerarFrases
    ? `"${palavra}" adicionada, mas a IA não gerou as frases agora (o aluno pode tentar de novo no cartão).`
    : `"${palavra}" adicionada ao vocabulário do aluno.`;
  renderizarListaAlunos();
  // Busca os campos de novo: a tela foi redesenhada durante o "await"
  const p = document.getElementById(`nova-palavra-${alunoId}`);
  const t = document.getElementById(`nova-traducao-${alunoId}`);
  if (p) p.value = "";
  if (t) t.value = "";
}

async function removerPalavraDoAluno(alunoId, palavraId) {
  const palavra = estadoAlunos[alunoId].palavras.find((p) => p.id === palavraId);
  if (!palavra || !(await confirmar(`Remover "${palavra.palavraEn}" do vocabulário do aluno?`, { botao: "Remover", perigo: true }))) return;
  try {
    await db.collection("usuarios").doc(alunoId).collection("palavras").doc(palavraId).delete();
  } catch (e) {
    console.error(e);
    alert(mensagemErroGravacao(e, "Não foi possível remover a palavra."));
  }
}

function trocarIdiomaFiltroAluno(alunoId, idioma) {
  const estado = estadoAlunos[alunoId];
  estado.idiomaFiltro = idiomaValido(idioma);
  estado.letraSelecionada = "TODAS";
  renderizarListaAlunos();
}

function selecionarLetraAluno(alunoId, letra) {
  const estado = estadoAlunos[alunoId];
  const abrindo = estado.letraSelecionada !== letra;
  estado.letraSelecionada = abrindo ? letra : "TODAS";

  if (abrindo) {
    marcarLetraComoVista(alunoId, letra);
  }

  renderizarListaAlunos();
}

// -------------------- ABA: RECADOS (com editar/excluir) --------------------

function montarAbaRecados(alunoId) {
  const estado = estadoAlunos[alunoId];

  const formulario = `
    <div class="caixa-mensagem" style="margin-bottom:1rem;">
      <textarea id="input-mensagem-${alunoId}" placeholder="Ex: Revise os phrasal verbs desta semana!"></textarea>
      <button class="btn btn-primario" style="margin-top:0.6em;" onclick="enviarMensagem('${alunoId}')">Enviar recado</button>
    </div>
  `;

  if (estado.mensagens.length === 0) {
    return formulario + `<p class="vazio">Nenhum recado enviado ainda.</p>`;
  }

  const lista = estado.mensagens.map((m) => {
    if (estado.mensagemEmEdicaoId === m.id) {
      return `
        <div class="mensagem-item">
          <textarea id="edicao-msg-${m.id}">${escapeHtml(m.texto)}</textarea>
          <div style="display:flex; gap:0.5em;">
            <button class="btn btn-primario" style="padding:0.4em 1em; font-size:0.85rem;"
              onclick="salvarEdicaoMensagem('${alunoId}','${m.id}')">Salvar</button>
            <button class="btn btn-secundario" style="padding:0.4em 1em; font-size:0.85rem;"
              onclick="cancelarEdicaoMensagem('${alunoId}')">Cancelar</button>
          </div>
        </div>
      `;
    }
    const data = m.criadoEm ? m.criadoEm.toDate().toLocaleDateString("pt-BR") : "";
    return `
      <div class="mensagem-item">
        <div class="acoes-msg">
          <button onclick="editarMensagem('${alunoId}','${m.id}')">Editar</button>
          <button class="excluir" onclick="excluirMensagem('${alunoId}','${m.id}')">Excluir</button>
        </div>
        ${escapeHtml(m.texto)}<br><span class="data-msg">${escapeHtml(data)}</span>
      </div>
    `;
  }).join("");

  return formulario + lista;
}

function editarMensagem(alunoId, msgId) {
  estadoAlunos[alunoId].mensagemEmEdicaoId = msgId;
  renderizarListaAlunos();
}

function cancelarEdicaoMensagem(alunoId) {
  estadoAlunos[alunoId].mensagemEmEdicaoId = null;
  renderizarListaAlunos();
}

async function salvarEdicaoMensagem(alunoId, msgId) {
  const novoTexto = document.getElementById(`edicao-msg-${msgId}`).value.trim();
  if (!novoTexto) return;
  try {
    await db.collection("usuarios").doc(alunoId).collection("mensagens")
      .doc(msgId).update({ texto: novoTexto });
    estadoAlunos[alunoId].mensagemEmEdicaoId = null;
    renderizarListaAlunos(); // fecha o editor (a atualização em tempo real chega antes de zerar o id)
  } catch (e) {
    console.error(e);
    alert("Não foi possível salvar o recado. Tente novamente.");
  }
}

async function excluirMensagem(alunoId, msgId) {
  if (!(await confirmar("Excluir esse recado? O aluno deixa de vê-lo.", { botao: "Excluir", perigo: true }))) return;
  try {
    await db.collection("usuarios").doc(alunoId).collection("mensagens").doc(msgId).delete();
  } catch (e) {
    console.error(e);
    alert("Não foi possível excluir o recado. Tente novamente.");
  }
}

// Envia o texto de um campo e limpa o campo só depois de gravar. O campo é buscado
// de novo depois do "await": a tela pode ter sido redesenhada nesse meio-tempo, e
// limpar a referência antiga não limparia o campo que está na tela.
async function enviarTextoDoCampo(idCampo, colecao) {
  const campo = document.getElementById(idCampo);
  const texto = campo ? campo.value.trim() : "";
  if (!texto) return;
  try {
    await colecao.add({ texto, criadoEm: firebase.firestore.FieldValue.serverTimestamp() });
    const atual = document.getElementById(idCampo);
    if (atual) atual.value = "";
  } catch (e) {
    console.error(e);
    alert("Não foi possível salvar agora. Confira sua internet e tente de novo — o texto continua no campo.");
  }
}

function enviarMensagem(alunoId) {
  return enviarTextoDoCampo(`input-mensagem-${alunoId}`,
    db.collection("usuarios").doc(alunoId).collection("mensagens"));
}

// -------------------- ABA: RELATÓRIO DE AULAS --------------------

function montarAbaRelatorio(alunoId) {
  const estado = estadoAlunos[alunoId];

  const formulario = `
    <div class="caixa-mensagem" style="margin-bottom:1rem;">
      <textarea id="input-relatorio-${alunoId}" placeholder='Ex: Na aula de hoje trabalhamos num jogo de conhecimento de palavras novas.'></textarea>
      <button class="btn btn-primario" style="margin-top:0.6em;" onclick="adicionarRelatorio('${alunoId}')">Registrar aula</button>
    </div>
  `;

  if (estado.relatorios.length === 0) {
    return formulario + `<p class="vazio">Nenhum registro de aula ainda.</p>`;
  }

  const lista = estado.relatorios.map((r) => {
    const data = r.criadoEm ? r.criadoEm.toDate().toLocaleDateString("pt-BR") : "";
    return `
      <div class="mensagem-item">
        <div class="acoes-msg">
          <button class="excluir" onclick="excluirRelatorio('${alunoId}','${r.id}')">Excluir</button>
        </div>
        ${escapeHtml(r.texto)}<br><span class="data-msg">${escapeHtml(data)}</span>
      </div>
    `;
  }).join("");

  return formulario + lista;
}

function adicionarRelatorio(alunoId) {
  return enviarTextoDoCampo(`input-relatorio-${alunoId}`,
    db.collection("usuarios").doc(alunoId).collection("relatorios"));
}

async function excluirRelatorio(alunoId, relatorioId) {
  if (!(await confirmar("Excluir esse registro de aula?", { botao: "Excluir", perigo: true }))) return;
  try {
    await db.collection("usuarios").doc(alunoId).collection("relatorios").doc(relatorioId).delete();
  } catch (e) {
    console.error(e);
    alert("Não foi possível excluir o registro. Tente novamente.");
  }
}

// -------------------- ABA: SALA DE AULA --------------------
// O professor deixa o link da aula online e os documentos usados em aula
// (título + link). Cada documento tem um bloco de anotações que o aluno escreve
// e o professor acompanha (só leitura), como o vocabulário.

function montarAbaSalaDeAula(alunoId) {
  const estado = estadoAlunos[alunoId];
  // Só o que foi deixado por este professor (o aluno pode ter vindo de outro)
  const link = estado.linkAula && estado.linkAula.professorId === professorIdAtual ? estado.linkAula.url : "";
  const documentos = estado.documentosAula.filter((d) => d.professorId === professorIdAtual);
  const arquivo = arquivosEscolhidos[alunoId];

  const blocoLink = `
    <div class="sala-secao">
      <h4>Link da aula</h4>
      <p class="dica-plano">Meet, Zoom, Teams... O aluno entra na aula por este link.</p>
      <div class="linha-sala">
        <input type="text" inputmode="url" id="input-link-aula-${alunoId}" placeholder="https://meet.google.com/..." value="${escapeHtml(link)}">
        <button class="btn btn-primario" onclick="salvarLinkAula('${alunoId}')">Salvar link</button>
      </div>
      ${link ? `
        <div class="acoes-link-aula">
          <a href="${escapeHtml(link)}" target="_blank" rel="noopener">Abrir a aula ${icone("external-link")}</a>
          <button class="excluir" onclick="removerLinkAula('${alunoId}')">Remover link</button>
        </div>` : ""}
    </div>`;

  const lista = montarListaDocumentosAula(documentos, {
    busca: estado.buscaDocumentos, pagina: estado.paginaDocumentos, idBusca: `busca-documentos-${alunoId}`,
    aoBuscar: `buscarDocumentosAluno('${alunoId}', this.value)`, aoMudarPagina: `irParaPaginaDocumentosAluno('${alunoId}', %n)`,
    vazio: "Nenhum documento adicionado ainda.",
    item: (d) => {
        const aberto = estado.notasDocumentoAbertas.has(d.id);
        const data = d.criadoEm ? d.criadoEm.toDate().toLocaleDateString("pt-BR") : "";
        const nota = aberto ? `
          <div class="bloco-notas-documento">
            ${d.anotacao
              ? `<span class="texto-nota-documento">${escapeHtml(d.anotacao)}</span>${d.anotacaoEm ? `<span class="data-msg">Atualizada em ${escapeHtml(d.anotacaoEm.toDate().toLocaleDateString("pt-BR"))}</span>` : ""}`
              : `<span class="vazio-inline">O aluno ainda não fez anotações sobre este documento.</span>`}
          </div>` : "";
        return `
          <div class="documento-aula">
            <div class="acoes-msg">
              <button class="excluir" onclick="removerDocumentoAula('${alunoId}','${d.id}')">Excluir</button>
            </div>
            ${d.url
              ? `<a class="titulo-documento" href="${escapeHtml(d.url)}" target="_blank" rel="noopener">${escapeHtml(d.titulo)}</a>`
              : `<button class="titulo-documento link-arquivo" onclick="abrirArquivoDocumentoProfessor('${alunoId}','${d.id}')">${escapeHtml(d.titulo)}</button>
                 <span class="data-msg">${escapeHtml(d.nomeArquivo)} · ${formatarTamanhoArquivo(d.tamanho)}</span>`}
            <span class="data-msg">${escapeHtml(data)}</span>
            <button class="btn-notas-documento ${d.anotacao ? "tem-nota" : ""}" onclick="alternarNotasDocumentoProfessor('${alunoId}','${d.id}')">
              ${aberto ? "Fechar anotações" : "Anotações do aluno"}${d.anotacao && !aberto ? " •" : ""}
            </button>
            ${nota}
          </div>`;
      }
  });

  const blocoDocumentos = `
    <div class="sala-secao">
      <h4>Documentos da aula</h4>
      <p class="dica-plano">Envie um arquivo (PDF, Word, imagem, áudio... até 10 MB) ou cole um link (Google Drive, YouTube...).</p>
      <div class="linha-sala">
        <input type="text" id="input-titulo-documento-${alunoId}" placeholder="Título (ex: Lesson 3 — Past simple)">
      </div>
      <div class="linha-sala">
        ${arquivo
          ? `<span class="arquivo-escolhido">${escapeHtml(arquivo.name)} (${formatarTamanhoArquivo(arquivo.size)})
               <button type="button" title="Tirar arquivo" aria-label="Tirar arquivo" onclick="escolherArquivoDocumento('${alunoId}', null)">${icone("x")}</button></span>`
          : `<label class="btn btn-secundario btn-escolher-arquivo">Escolher arquivo
               <input type="file" id="input-arquivo-documento-${alunoId}" hidden onchange="escolherArquivoDocumento('${alunoId}', this.files[0])">
             </label>
             <input type="text" inputmode="url" id="input-url-documento-${alunoId}" placeholder="ou cole um link: https://drive.google.com/...">`}
        <button class="btn btn-primario" id="btn-adicionar-documento-${alunoId}" onclick="adicionarDocumentoAula('${alunoId}')" ${envioEmAndamento[alunoId] ? "disabled" : ""}>
          ${envioEmAndamento[alunoId] ? escapeHtml(envioEmAndamento[alunoId]) : "Adicionar documento"}
        </button>
      </div>
      ${lista}
    </div>`;

  return blocoLink + blocoDocumentos;
}

async function salvarLinkAula(alunoId) {
  const campo = document.getElementById(`input-link-aula-${alunoId}`);
  const url = normalizarLink(campo ? campo.value : "");
  if (!url) {
    alert("Cole um link válido, começando com https:// (ex: https://meet.google.com/abc-defg-hij).");
    return;
  }
  try {
    await db.collection("usuarios").doc(alunoId).collection("salaDeAula").doc("link").set({
      url, professorId: professorIdAtual, atualizadoEm: firebase.firestore.FieldValue.serverTimestamp()
    });
  } catch (e) {
    console.error(e);
    alert("Não foi possível salvar o link. Tente novamente.");
  }
}

async function removerLinkAula(alunoId) {
  if (!(await confirmar("Remover o link da aula? O aluno deixa de vê-lo.", { botao: "Remover", perigo: true }))) return;
  try {
    await db.collection("usuarios").doc(alunoId).collection("salaDeAula").doc("link").delete();
    const campo = document.getElementById(`input-link-aula-${alunoId}`);
    if (campo) campo.value = "";
  } catch (e) {
    console.error(e);
    alert("Não foi possível remover o link. Tente novamente.");
  }
}

// Arquivo escolhido (ainda não enviado), por aluno. Fica guardado aqui porque a
// tela é redesenhada a cada atualização em tempo real — e um <input type=file>
// redesenhado perde o arquivo escolhido.
const arquivosEscolhidos = {};
const envioEmAndamento = {}; // {alunoId: "Enviando 40%..."} enquanto um arquivo sobe

function escolherArquivoDocumento(alunoId, arquivo) {
  if (arquivo && arquivo.size > TAMANHO_MAXIMO_ARQUIVO) {
    alert(`Esse arquivo tem ${formatarTamanhoArquivo(arquivo.size)}. O limite é 10 MB — para arquivos maiores, use um link (ex: Google Drive).`);
    arquivo = null;
  }
  if (arquivo) {
    arquivosEscolhidos[alunoId] = arquivo;
    // Sem título digitado, usa o nome do arquivo (sem a extensão)
    const campoTitulo = document.getElementById(`input-titulo-documento-${alunoId}`);
    if (campoTitulo && !campoTitulo.value.trim()) campoTitulo.value = arquivo.name.replace(/\.[^.]+$/, "").slice(0, 200);
  } else {
    delete arquivosEscolhidos[alunoId];
  }
  renderizarListaAlunos();
}

// Envia o arquivo em pedaços e só então cria o documento — o aluno nunca vê
// um documento com o arquivo pela metade
async function enviarArquivoDocumento(alunoId, titulo, arquivo) {
  const docRef = db.collection("usuarios").doc(alunoId).collection("documentosAula").doc();
  try {
    const partes = await enviarPartesDoArquivo(docRef, arquivo, (pct) => {
      envioEmAndamento[alunoId] = `Enviando ${pct}%...`;
      renderizarListaAlunos();
    });
    await docRef.set({
      titulo, professorId: professorIdAtual, criadoEm: firebase.firestore.FieldValue.serverTimestamp(),
      nomeArquivo: arquivo.name.slice(0, 200), tipoArquivo: (arquivo.type || "").slice(0, 200),
      tamanho: arquivo.size, partes
    });
  } catch (e) {
    apagarPartesDoDocumento(docRef).catch(() => {}); // não deixa pedaços soltos
    throw e;
  }
}

async function adicionarDocumentoAula(alunoId) {
  if (envioEmAndamento[alunoId]) return;
  const campoTitulo = document.getElementById(`input-titulo-documento-${alunoId}`);
  const campoUrl = document.getElementById(`input-url-documento-${alunoId}`);
  const titulo = (campoTitulo ? campoTitulo.value : "").trim().slice(0, 200);
  const arquivo = arquivosEscolhidos[alunoId];
  const url = arquivo ? "" : normalizarLink(campoUrl ? campoUrl.value : "");
  if (!titulo) { alert("Dê um título ao documento."); return; }
  if (!arquivo && !url) { alert("Escolha um arquivo ou cole um link válido, começando com https://."); return; }
  try {
    if (arquivo) {
      await enviarArquivoDocumento(alunoId, titulo, arquivo);
      delete arquivosEscolhidos[alunoId];
    } else {
      await db.collection("usuarios").doc(alunoId).collection("documentosAula").add({
        titulo, url, professorId: professorIdAtual, criadoEm: firebase.firestore.FieldValue.serverTimestamp()
      });
    }
    delete envioEmAndamento[alunoId];
    renderizarListaAlunos();
    // Busca os campos de novo: a tela pode ter sido redesenhada durante o "await"
    const t = document.getElementById(`input-titulo-documento-${alunoId}`);
    const u = document.getElementById(`input-url-documento-${alunoId}`);
    if (t) t.value = "";
    if (u) u.value = "";
  } catch (e) {
    console.error(e);
    delete envioEmAndamento[alunoId];
    renderizarListaAlunos();
    alert("Não foi possível adicionar o documento. Confira sua internet e tente novamente.");
  }
}

async function removerDocumentoAula(alunoId, documentoId) {
  if (!(await confirmar("Excluir esse documento? O aluno deixa de vê-lo, junto com as anotações dele sobre o documento.", { botao: "Excluir", perigo: true }))) return;
  try {
    const ref = db.collection("usuarios").doc(alunoId).collection("documentosAula").doc(documentoId);
    await apagarPartesDoDocumento(ref);
    await ref.delete();
  } catch (e) {
    console.error(e);
    alert("Não foi possível excluir o documento. Tente novamente.");
  }
}

function buscarDocumentosAluno(alunoId, texto) {
  estadoAlunos[alunoId].buscaDocumentos = texto;
  estadoAlunos[alunoId].paginaDocumentos = 1;
  renderizarListaAlunos();
}

function irParaPaginaDocumentosAluno(alunoId, n) {
  estadoAlunos[alunoId].paginaDocumentos = n;
  renderizarListaAlunos();
}

function abrirArquivoDocumentoProfessor(alunoId, documentoId) {
  const documento = estadoAlunos[alunoId].documentosAula.find((d) => d.id === documentoId);
  if (documento) abrirVisualizador(db.collection("usuarios").doc(alunoId).collection("documentosAula").doc(documentoId), documento, true);
}

function alternarNotasDocumentoProfessor(alunoId, documentoId) {
  const abertas = estadoAlunos[alunoId].notasDocumentoAbertas;
  if (abertas.has(documentoId)) abertas.delete(documentoId); else abertas.add(documentoId);
  renderizarListaAlunos();
}

// -------------------- CÓDIGO DO PROFESSOR --------------------

// Copia o código do professor (botão do topo ou o das Configurações)
async function copiarCodigo(idStatus = "status-copiar") {
  const codigo = document.getElementById("codigo-professor").textContent;
  const status = document.getElementById(idStatus);
  try {
    await navigator.clipboard.writeText(codigo);
    status.textContent = "Copiado!";
  } catch (e) {
    // Sem permissão de área de transferência (alguns navegadores/celulares)
    status.textContent = "Não deu pra copiar — selecione o código e copie manualmente.";
  }
  setTimeout(() => (status.textContent = ""), 2500);
}

// -------------------- AGENDA: DISPONIBILIDADE --------------------

// Escuta em tempo real TODAS as aulas deste professor (de todos os alunos vinculados).
// Uma coleção no nível raiz porque tanto a visão geral da agenda quanto a aba
// "Aulas marcadas" de cada aluno usam o mesmo cache, sem precisar de um listener por aluno.
function escutarAulasDoProfessor(uid) {
  db.collection("aulas").where("professorId", "==", uid)
    .onSnapshot((snap) => {
      aulasCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (!snap.metadata.fromCache) { aulasProfessorCarregadas = true; verificarDiasSemAula(); }
      renderizarListaAlunos();
      renderizarHojeProfessor();
      renderizarAlunosSemApp();
      renderizarHorariosMarcarAula(); // um horário pode ter acabado de ser ocupado
    });
  // "em 25 min" e as aulas que já passaram mudam com o relógio, mesmo sem dado novo
  setInterval(renderizarHojeProfessor, 60 * 1000);
  setInterval(verificarDiasSemAula, 5 * 60 * 1000); // painel aberto quando dão 20h
}

// -------------------- AGENDA: HOJE E PRÓXIMAS AULAS --------------------
// Igual ao painel da barbearia: a próxima aula em destaque, as aulas dos próximos
// dias agrupadas por dia e, separadas, as que já passaram sem ninguém marcar
// como concluída (aluno faltou, ou o professor esqueceu de concluir).

const DIAS_PAINEL_HOJE = 7;
const NOMES_DIAS_CURTOS_PROF = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

// Iniciais do nome para o círculo ao lado do aluno ("Beatriz Souza" → "BS")
function iniciaisDoNome(nome) {
  const partes = String(nome || "?").trim().split(/\s+/).filter(Boolean);
  const letras = partes.length > 1 ? partes[0][0] + partes[partes.length - 1][0] : (partes[0] || "?").slice(0, 2);
  return letras.toUpperCase();
}

function inicioDaAula(a) {
  return new Date(`${a.data}T${a.horaInicio}:00`);
}

function fimDaAula(a) {
  const fim = a.horaFim || somarMinutos(a.horaInicio, (configAgendaAtual && configAgendaAtual.duracaoAulaMinutos) || DURACAO_PADRAO_MINUTOS);
  return new Date(`${a.data}T${fim}:00`);
}

function rotuloDiaPainel(dataIso, hojeIso, amanhaIso) {
  if (dataIso === hojeIso) return "Hoje";
  if (dataIso === amanhaIso) return "Amanhã";
  return `${NOMES_DIAS_CURTOS_PROF[new Date(`${dataIso}T12:00:00`).getDay()]}, ${formatarDataBR(dataIso).slice(0, 5)}`;
}

// "agora" / "em 25 min" / "em 2h 10min" pra hoje; "Amanhã às 09:00" / "Qua, 29/10 às 14:00" depois
function rotuloQuandoAula(a, agora, hojeIso, amanhaIso) {
  if (a.data !== hojeIso) return `${rotuloDiaPainel(a.data, hojeIso, amanhaIso)} às ${a.horaInicio}`;
  const minutos = Math.round((inicioDaAula(a).getTime() - agora.getTime()) / 60000);
  if (minutos <= 0) return "agora";
  if (minutos < 60) return `em ${minutos} min`;
  const h = Math.floor(minutos / 60), m = minutos % 60;
  return `em ${h}h${m ? ` ${m}min` : ""}`;
}

function linhaAulaPainel(a, mostrarData) {
  const concluida = a.status === "concluida";
  const acoes = concluida
    ? `<span class="selo-concluida">${icone("circle-check")} Concluída</span><button class="btn btn-secundario btn-mini" onclick="abrirEditarAula('${a.id}')">Editar</button><button class="btn btn-secundario btn-mini" onclick="desfazerConclusaoAula('${a.id}')">Desfazer</button>`
    : `<button class="btn btn-secundario btn-mini" onclick="abrirEditarAula('${a.id}')">Editar</button><button class="btn btn-secundario btn-mini" onclick="concluirAula('${a.id}')">Concluir</button><button class="excluir" onclick="cancelarAulaComoProfessor('${a.id}')">Cancelar</button>`;
  return `
    <div class="cartao-aula${concluida ? " aula-concluida" : ""}">
      <div class="aula-info">
        <strong>${escapeHtml(a.alunoNome)}</strong>
        <span>${mostrarData ? `${formatarDataBR(a.data).slice(0, 5)} · ` : ""}${escapeHtml(faixaHorario(a.horaInicio, a.horaFim))}</span>
        <span class="badge-modalidade badge-${a.modalidade}">${legendaModalidade(a.modalidade)}</span>
        ${a.reposicao ? '<span class="badge-status badge-reposicao">Reposição</span>' : ""}
        ${badgeIdiomaAula(a)}
        ${aulaEmAndamento(a) ? '<span class="badge-status badge-status-em-andamento">Em andamento</span>' : ""}
      </div>
      <div class="aula-acoes">${acoes}</div>
    </div>`;
}

// Aula que o professor registrou enquanto acontecia: no fim do horário vira concluída
const aulasSendoConcluidas = new Set();
function concluirAulasQueTerminaram(agora) {
  aulasCache.filter((a) => a.status === "agendada" && a.concluirAoTerminar && fimDaAula(a) <= agora && !aulasSendoConcluidas.has(a.id))
    .forEach((a) => {
      aulasSendoConcluidas.add(a.id);
      db.collection("aulas").doc(a.id).update({ status: "concluida", concluirAoTerminar: firebase.firestore.FieldValue.delete() })
        .catch((e) => { aulasSendoConcluidas.delete(a.id); console.warn("Não foi possível concluir a aula:", e); });
    });
}

function renderizarHojeProfessor() {
  const container = document.getElementById("painel-hoje-professor");
  if (!container) return;

  const agora = new Date();
  const hojeIso = dataDeHojeISO();
  const amanha = new Date(); amanha.setDate(amanha.getDate() + 1);
  const amanhaIso = chaveDataISO(amanha);
  const limite = new Date(); limite.setDate(limite.getDate() + DIAS_PAINEL_HOJE);
  const limiteIso = chaveDataISO(limite);
  const ordenar = (lista) => lista.sort((a, b) => (a.data + a.horaInicio).localeCompare(b.data + b.horaInicio));

  if (idiomaAtivoProfessor && !idiomasAtuaisProfessor.includes(idiomaAtivoProfessor)) idiomaAtivoProfessor = null;
  // Avisos de todos os idiomas: o contador da aba e os números do filtro contam tudo
  concluirAulasQueTerminaram(agora);
  const todasAtrasadas = aulasCache.filter((a) => a.status === "agendada" && fimDaAula(a) <= agora && !a.concluirAoTerminar);
  const todosPedidos = aulasCache.filter((a) => a.status === "pendente");
  const todosLembretes = lembretesAlunosSemApp();
  atualizarContadorPedidos(todasAtrasadas.length + todosPedidos.length + todosLembretes.length);
  const avisosPorIdioma = {};
  [...todasAtrasadas, ...todosPedidos].forEach((a) => {
    const id = idiomaValido(a.idioma);
    avisosPorIdioma[id] = (avisosPorIdioma[id] || 0) + 1;
  });
  todosLembretes.forEach((l) => { avisosPorIdioma[l.idioma] = (avisosPorIdioma[l.idioma] || 0) + 1; });
  const totalAvisos = todasAtrasadas.length + todosPedidos.length + todosLembretes.length;

  // Já passaram e continuam "agendada": ninguém concluiu nem cancelou
  const atrasadas = ordenar(todasAtrasadas.filter(noFiltroAgenda));
  // Próximos dias: as que ainda vão acontecer, mais as de hoje já concluídas (com "Desfazer")
  const proximas = ordenar(aulasCache.filter(noFiltroAgenda).filter((a) =>
    a.data >= hojeIso && a.data <= limiteIso &&
    ((a.status === "agendada" && fimDaAula(a) > agora) || (a.status === "concluida" && a.data === hojeIso))));
  const proxima = proximas.find((a) => a.status === "agendada");

  const grupos = [];
  proximas.forEach((a) => {
    const ultimo = grupos[grupos.length - 1];
    if (!ultimo || ultimo.data !== a.data) grupos.push({ data: a.data, aulas: [a] });
    else ultimo.aulas.push(a);
  });

  const pedidos = ordenar(todosPedidos.filter(noFiltroAgenda));
  const lembretes = todosLembretes.filter((l) => !idiomaAtivoProfessor || l.idioma === idiomaAtivoProfessor);

  const aulasHoje = proximas.filter((a) => a.data === hojeIso && a.status === "agendada").length;
  const resumo = [`${aulasHoje} ${aulasHoje === 1 ? "aula hoje" : "aulas hoje"}`];
  if (atrasadas.length) resumo.push(`${atrasadas.length} para confirmar`);

  // O seletor de idioma fica no topo do painel (vale para a página toda)
  const seletorTopo = document.getElementById("seletor-idioma-professor");
  if (seletorTopo) {
    seletorTopo.hidden = idiomasAtuaisProfessor.length < 2;
    seletorTopo.innerHTML = idiomasAtuaisProfessor.length < 2 ? "" : `
      <span class="rotulo-seletor-idioma">Idioma:</span>
      <button type="button" class="chip-idioma${!idiomaAtivoProfessor ? " ativo" : ""}" onclick="selecionarIdiomaProfessor('')">
        Todos${totalAvisos ? ` <span class="contador-pedidos">${totalAvisos}</span>` : ""}</button>
      ${idiomasAtuaisProfessor.map((id) => `
        <button type="button" class="chip-idioma${idiomaAtivoProfessor === id ? " ativo" : ""}" data-idioma="${id}" onclick="selecionarIdiomaProfessor('${id}')">
          <span class="ponto-idioma" style="background:${IDIOMAS[id].cor}"></span>${IDIOMAS[id].nome}${avisosPorIdioma[id] ? ` <span class="contador-pedidos">${avisosPorIdioma[id]}</span>` : ""}</button>`).join("")}`;
  }

  renderizarDestaqueProximaAula(proxima, proximas, agora, hojeIso, amanhaIso);

  container.innerHTML = `
    ${montarCompromissosProximos(hojeIso, amanhaIso)}
    ${atrasadas.length ? `
      <div class="cartao-pedidos-reposicao" id="confirmar-aulas">
        <h3>${atrasadas.length === 1 ? "1 aula para confirmar" : `${atrasadas.length} aulas para confirmar`}</h3>
        <p>A aula aconteceu? Se não foi realizada, o aluno ganha 1 reposição automaticamente.</p>
        ${atrasadas.map((a) => `
          <div class="cartao-aula">
            <div class="aula-info">
              <strong>${escapeHtml(a.alunoNome)}</strong>
              <span>${escapeHtml(rotuloDiaPainel(a.data, hojeIso, amanhaIso))} · ${escapeHtml(faixaHorario(a.horaInicio, a.horaFim))}</span>
              <span class="badge-modalidade badge-${a.modalidade}">${legendaModalidade(a.modalidade)}</span>
              ${a.reposicao ? '<span class="badge-status badge-reposicao">Reposição</span>' : ""}
              ${badgeIdiomaAula(a)}
            </div>
            ${escolhaNaoRealizada.aulaId === a.id ? montarEscolhaIdiomaReposicao(a) : `
            <div class="aula-acoes">
              <button class="btn btn-secundario btn-mini" onclick="abrirEditarAula('${a.id}')">Editar</button>
              <button class="btn btn-primario btn-mini" onclick="concluirAula('${a.id}')">Foi realizada</button>
              <button class="btn btn-secundario btn-mini" onclick="marcarAulaNaoRealizada('${a.id}')">Não foi realizada</button>
            </div>`}
          </div>`).join("")}
      </div>` : ""}
    ${lembretes.length ? `
      <div class="cartao-pedidos-reposicao" id="lembretes-sem-app">
        <h3>Marque as aulas dos alunos sem app</h3>
        <p>Esse aviso aparece todo dia até a aula ser marcada.</p>
        ${lembretes.map((l) => `
          <div class="cartao-aula">
            <div class="aula-info">
              <strong>${escapeHtml(l.aluno.nome)}</strong>
              <span>${escapeHtml(l.motivo)}</span>
            </div>
            <div class="aula-acoes">
              <button class="btn btn-primario btn-mini" onclick="abrirMarcarAula('${l.aluno.id}')">Marcar aula</button>
            </div>
          </div>`).join("")}
      </div>` : ""}
    ${pedidos.length ? `
      <div class="cartao-pedidos-reposicao" id="pedidos-reposicao">
        <h3>${icone("ticket")} ${pedidos.length === 1 ? "1 pedido" : `${pedidos.length} pedidos`} para aprovar</h3>
        <p>O horário fica reservado até você decidir.${pedidos.some((a) => a.horarioSugerido) ? " <strong>Horário sugerido</strong>: o aluno quer um horário fora da sua agenda." : ""}${pedidos.some((a) => a.reposicao && !a.horarioSugerido) ? " Reposição sem crédito: aprovar já conta como 1 crédito usado." : ""}</p>
        ${pedidos.map((a) => `
          <div class="cartao-aula">
            <div class="aula-info">
              <strong>${escapeHtml(a.alunoNome)}</strong>
              <span>${escapeHtml(rotuloDiaPainel(a.data, hojeIso, amanhaIso))} · ${escapeHtml(faixaHorario(a.horaInicio, a.horaFim))}</span>
              <span class="badge-modalidade badge-${a.modalidade}">${legendaModalidade(a.modalidade)}</span>
              ${a.horarioSugerido ? '<span class="badge-status badge-horario-sugerido">Horário sugerido</span>' : ""}
              ${a.reposicao ? '<span class="badge-status badge-reposicao">Reposição</span>' : ""}
              ${badgeIdiomaAula(a)}
              ${inicioDaAula(a) < agora ? '<span class="badge-status badge-status-recusada">Horário já passou</span>' : ""}
            </div>
            ${acoesAulaHtml(a)}
          </div>`).join("")}
      </div>` : ""}
    <div class="cartao-proximas-aulas">
      <div class="cabecalho-proximas-aulas">
        <h3>Aulas dos próximos ${DIAS_PAINEL_HOJE} dias</h3>
        <span>${resumo.join(" · ")}</span>
      </div>
      ${grupos.length ? grupos.map((g) => `
        <div class="grupo-dia-aulas">
          <div class="titulo-grupo-dia">${rotuloDiaPainel(g.data, hojeIso, amanhaIso)}</div>
          ${g.aulas.map((a) => linhaAulaPainel(a, false)).join("")}
        </div>`).join("") : `<p class="vazio">Nenhuma aula marcada nos próximos ${DIAS_PAINEL_HOJE} dias.</p>`}
    </div>`;
}

// Próxima aula em destaque no topo da página (vale para todas as abas): quem, quando,
// quanto falta e quantas aulas ainda tem hoje. Sem aula, um atalho para marcar uma.
function renderizarDestaqueProximaAula(proxima, proximas, agora, hojeIso, amanhaIso) {
  const destaque = document.getElementById("destaque-proxima-aula-prof");
  if (!destaque) return;
  if (!proxima) {
    destaque.innerHTML = `
      <div class="destaque-aula destaque-vazio cartao-proxima-aula">
        <div class="rotulo-destaque">Próxima aula</div>
        <p class="titulo-destaque">Nenhuma aula nos próximos ${DIAS_PAINEL_HOJE} dias</p>
        <p class="texto-destaque">Quando um aluno marcar uma aula, ela aparece aqui.</p>
        <button class="btn btn-destaque btn-marcar-aula" onclick="abrirMarcarAula()">Marcar uma aula</button>
      </div>`;
    return;
  }
  const restantesHoje = proximas.filter((a) => a.data === hojeIso && a.status === "agendada" && a.id !== proxima.id).length;
  const contagem = proxima.data === hojeIso
    ? (rotuloQuandoAula(proxima, agora, hojeIso, amanhaIso) === "agora" ? "Acontecendo agora" : `Começa ${rotuloQuandoAula(proxima, agora, hojeIso, amanhaIso)}`)
    : rotuloDiaPainel(proxima.data, hojeIso, amanhaIso);
  destaque.innerHTML = `
    <div class="destaque-aula cartao-proxima-aula">
      <div class="topo-destaque">
        <span class="rotulo-destaque">Próxima aula</span>
        <span class="contagem-aula">${escapeHtml(contagem)}</span>
      </div>
      <div class="aluno-destaque">
        <span class="avatar-aluno avatar-claro" aria-hidden="true">${escapeHtml(iniciaisDoNome(proxima.alunoNome))}</span>
        <strong>${escapeHtml(proxima.alunoNome)}</strong>
      </div>
      <div class="quando-destaque">
        <span class="dia-destaque">${escapeHtml(rotuloDiaPainel(proxima.data, hojeIso, amanhaIso))}</span>
        <span class="hora-destaque">${escapeHtml(faixaHorario(proxima.horaInicio, proxima.horaFim))}</span>
      </div>
      <div class="aula-info">
        <span class="badge-modalidade badge-${proxima.modalidade}">${legendaModalidade(proxima.modalidade)}</span>
        ${proxima.reposicao ? '<span class="badge-status badge-reposicao">Reposição</span>' : ""}
        ${badgeIdiomaAula(proxima)}
      </div>
      <p class="rodape-destaque">${restantesHoje ? `Depois dela, mais ${restantesHoje} ${restantesHoje === 1 ? "aula" : "aulas"} hoje.` : (proxima.data === hojeIso ? "É a última aula de hoje." : "Nenhuma outra aula hoje.")}</p>
    </div>`;
}

// -------------------- IDIOMA DO PAINEL --------------------
// Professor que ensina mais de um idioma escolhe, no topo do painel, um idioma
// (ou todos): a visão geral da turma, a Agenda, o calendário, os alunos e a
// configuração de disponibilidade passam a mostrar só aquele idioma. O contador
// da aba Agenda continua contando os avisos de todos.
let idiomaAtivoProfessor = (() => {
  try { return localStorage.getItem("idiomaPainelProfessor") || null; } catch (e) { return null; }
})(); // null = todos

function noFiltroAgenda(aula) {
  return !idiomaAtivoProfessor || aulaDoIdioma(aula, idiomaAtivoProfessor);
}

function selecionarIdiomaProfessor(idioma) {
  idiomaAtivoProfessor = idioma && idiomasAtuaisProfessor.includes(idioma) ? idioma : null;
  try { localStorage.setItem("idiomaPainelProfessor", idiomaAtivoProfessor || ""); } catch (e) {}
  const idiomaSemApp = document.getElementById("input-idioma-sem-app");
  if (idiomaSemApp && idiomaAtivoProfessor) idiomaSemApp.value = idiomaAtivoProfessor;
  renderizarHojeProfessor();
  renderizarListaAlunos(); // também redesenha a visão geral e o calendário
  renderizarAlunosSemApp();
}

// Contador de avisos na aba "Agenda": pedidos de
// reposição, aulas para confirmar e alunos sem app esperando aula
function atualizarContadorPedidos(qtd) {
  const aba = document.getElementById("btn-aba-agenda");
  if (aba) aba.innerHTML = `${icone("calendar")}Agenda${qtd ? ` <span class="contador-pedidos" title="Avisos da agenda">${qtd}</span>` : ""}`;
}

// Cria uma notificação para o aluno (sino na tela dele), do idioma a que ela se refere
function notificacaoParaAluno(tipo, texto, idioma) {
  return { tipo, texto, idioma: idiomaValido(idioma), lida: false, professorId: professorIdAtual, criadoEm: firebase.firestore.FieldValue.serverTimestamp() };
}

function descricaoAula(a) {
  return `${IDIOMAS[idiomaValido(a.idioma)].nome}, ${formatarDataBR(a.data)} às ${a.horaInicio}`;
}

// Aprovar: a aula vira "agendada" e o professor concede os minutos que ela usa
// (a duração dela), então o saldo do aluno não muda
async function aprovarPedidoReposicao(aulaId) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  if (!aula) return;
  const aluno = alunosCache.find((a) => a.id === aula.alunoId);
  // Confirmação pelo WhatsApp do aluno: a aba abre antes do "await" (senão o celular
  // bloqueia o popup) e só recebe o endereço depois de a aprovação ser gravada
  const telefone = telefoneDoAluno(aula.alunoId);
  const linkConfirmacao = telefone
    ? linkWhatsapp(telefone, mensagemConfirmacaoPeloProfessor(aula.alunoNome || (aluno && aluno.nome) || "", aula.data, aula.horaInicio, aula.modalidade, aula.idioma, aula.reposicao))
    : null;
  const abaWhatsapp = linkConfirmacao ? window.open("", "_blank") : null;
  const lote = db.batch();
  lote.update(db.collection("aulas").doc(aulaId), { status: "agendada" });
  if (aluno) {
    const idioma = idiomaValido(aula.idioma);
    if (aula.reposicao && !aula.horarioSugerido) {
      // Reposição sem crédito: aprovar concede o tempo da aula
      gravarReposicoesConcedidas(lote, aluno.id, idioma, creditosDoAluno(aluno.id, idioma).concedidas + duracaoDaAula(aula));
    } else if (aula.reposicao) {
      // Horário sugerido que também é reposição: concede só o que faltar no saldo
      const { concedidas, usadas } = creditosDoAluno(aluno.id, idioma);
      const falta = usadas + duracaoDaAula(aula) - concedidas;
      if (falta > 0) gravarReposicoesConcedidas(lote, aluno.id, idioma, concedidas + falta);
    }
    lote.set(db.collection("usuarios").doc(aluno.id).collection("notificacoes").doc(), aula.horarioSugerido
      ? notificacaoParaAluno("horario-aprovado", `Seu pedido de horário (${descricaoAula(aula)}) foi aprovado. A aula está confirmada.`, aula.idioma)
      : notificacaoParaAluno("reposicao-aprovada", `Seu pedido de reposição (${descricaoAula(aula)}) foi aprovado. A aula está confirmada.`, aula.idioma));
  }
  try {
    await lote.commit();
    if (abaWhatsapp) abaWhatsapp.location = linkConfirmacao;
  } catch (e) {
    console.error(e);
    if (abaWhatsapp) abaWhatsapp.close();
    alert("Não foi possível aprovar o pedido agora. Tente novamente.");
  }
}

async function recusarPedidoReposicao(aulaId) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  if (!aula) return;
  const oPedido = aula.horarioSugerido ? "o pedido de horário" : "o pedido de reposição";
  if (!(await confirmar(`Recusar ${oPedido} de ${aula.alunoNome} (${descricaoAula(aula)})? O horário volta a ficar livre.`, { botao: "Recusar pedido", perigo: true }))) return;
  const lote = db.batch();
  lote.update(db.collection("aulas").doc(aulaId), { status: "recusada" });
  if (alunosCache.some((a) => a.id === aula.alunoId)) {
    lote.set(db.collection("usuarios").doc(aula.alunoId).collection("notificacoes").doc(), aula.horarioSugerido
      ? notificacaoParaAluno("horario-recusado", `Seu pedido de horário (${descricaoAula(aula)}) foi recusado pelo professor. Escolha outro horário na agenda.`, aula.idioma)
      : notificacaoParaAluno("reposicao-recusada", `Seu pedido de reposição (${descricaoAula(aula)}) foi recusado pelo professor. O horário foi liberado.`, aula.idioma));
  }
  try {
    await lote.commit();
  } catch (e) {
    console.error(e);
    alert("Não foi possível recusar o pedido agora. Tente novamente.");
  }
}

// -------------------- AULA NÃO REALIZADA --------------------
// A aula passou e não aconteceu: vira "nao-realizada" (não conta no plano) e o
// aluno ganha 1 reposição. Se ela já era uma reposição, o crédito usado volta
// sozinho (aula não realizada não conta como reposição usada); senão, o
// professor concede +1. O aluno do app é avisado no sino.

// Idioma de um aluno sem app (cadastros antigos, sem o campo: o idioma principal)
function idiomaDoAlunoSemApp(aluno) {
  return idiomaValido(aluno.idioma || idiomasAtuaisProfessor[0]);
}

// Reposição de um aluno do app ou sem app, num idioma, EM MINUTOS: {concedidas, usadas, saldo}.
// O aluno sem app estuda um idioma só; a reposição dele é desse idioma.
function creditosDoAluno(alunoId, idioma) {
  const aulas = aulasCache.filter((a) => a.alunoId === alunoId);
  const usadas = minutosReposicaoUsados(aulas, professorIdAtual, idioma);
  const semApp = alunosSemAppCache.find((a) => a.id === alunoId);
  const aluno = alunosCache.find((a) => a.id === alunoId);
  const concedidas = semApp ? (idiomaDoAlunoSemApp(semApp) === idioma ? minutosConcedidos(semApp) : 0)
    : aluno ? planoNoIdioma(aluno, idioma).minutosReposicao : 0;
  return { concedidas, usadas, saldo: Math.max(0, concedidas - usadas) };
}

// Grava um novo total de MINUTOS de reposição concedidos, num idioma, no lote
// (perfil do aluno ou cadastro sem app)
function gravarReposicoesConcedidas(lote, alunoId, idioma, totalMinutos) {
  const minutos = Math.max(0, Math.round(totalMinutos));
  const semApp = alunosSemAppCache.find((a) => a.id === alunoId);
  if (semApp) {
    if (idiomaDoAlunoSemApp(semApp) !== idioma) return;
    lote.update(db.collection("usuarios").doc(professorIdAtual).collection("alunosSemApp").doc(alunoId),
      { minutosReposicao: minutos });
    return;
  }
  const aluno = alunosCache.find((a) => a.id === alunoId);
  if (!aluno) return;
  lote.update(db.collection("usuarios").doc(alunoId), {
    plano: planoComMudanca(aluno, professorIdAtual, idiomasAtuaisProfessor, idioma, { minutosReposicao: minutos })
  });
}

// Com mais de um idioma, "Não foi realizada" pergunta de qual idioma é a reposição
// (já vem o idioma da aula). A escolha fica guardada aqui porque a Agenda é
// redesenhada a cada minuto e a cada atualização em tempo real.
let escolhaNaoRealizada = { aulaId: null, idioma: null };

function montarEscolhaIdiomaReposicao(a) {
  return `
    <div class="escolha-idioma-reposicao">
      <label>Reposição de
        <select onchange="escolhaNaoRealizada.idioma = this.value">
          ${idiomasAtuaisProfessor.map((id) => `<option value="${id}" ${id === escolhaNaoRealizada.idioma ? "selected" : ""}>${IDIOMAS[id].nome}</option>`).join("")}
        </select>
      </label>
      <button class="btn btn-primario btn-mini" onclick="confirmarAulaNaoRealizada('${a.id}')">Confirmar: não foi realizada</button>
      <button class="link-trocar" onclick="cancelarEscolhaNaoRealizada()">Cancelar</button>
    </div>`;
}

function cancelarEscolhaNaoRealizada() {
  escolhaNaoRealizada = { aulaId: null, idioma: null };
  renderizarHojeProfessor();
}

async function marcarAulaNaoRealizada(aulaId) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  if (!aula) return;
  // Aula que já era reposição: o crédito usado volta sozinho, no idioma dela
  if (idiomasAtuaisProfessor.length > 1 && !aula.reposicao) {
    escolhaNaoRealizada = { aulaId, idioma: idiomaValido(aula.idioma) };
    renderizarHojeProfessor();
    return;
  }
  if (!(await confirmar(`A aula de ${aula.alunoNome} (${descricaoAula(aula)}) não foi realizada?\n\n${aula.reposicao ? "Os minutos de reposição que ela usou voltam para o aluno." : `O aluno ganha ${formatarMinutos(duracaoDaAula(aula))} de reposição para marcar outra aula.`}`, { botao: "Não foi realizada" }))) return;
  registrarAulaNaoRealizada(aula, idiomaValido(aula.idioma));
}

function confirmarAulaNaoRealizada(aulaId) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  const idioma = idiomaValido(escolhaNaoRealizada.idioma);
  escolhaNaoRealizada = { aulaId: null, idioma: null };
  if (aula) registrarAulaNaoRealizada(aula, idioma);
}

async function registrarAulaNaoRealizada(aula, idioma) {
  const lote = db.batch();
  const gerarCredito = !aula.reposicao;
  const minutos = duracaoDaAula(aula);
  lote.update(db.collection("aulas").doc(aula.id), gerarCredito
    ? { status: "nao-realizada", reposicaoGerada: true, idiomaReposicao: idioma, minutosReposicaoGerados: minutos }
    : { status: "nao-realizada", reposicaoGerada: false });
  if (gerarCredito) gravarReposicoesConcedidas(lote, aula.alunoId, idioma, creditosDoAluno(aula.alunoId, idioma).concedidas + minutos);
  if (alunosCache.some((a) => a.id === aula.alunoId)) {
    lote.set(db.collection("usuarios").doc(aula.alunoId).collection("notificacoes").doc(),
      notificacaoParaAluno("aula-nao-realizada", gerarCredito
        ? `A aula (${descricaoAula(aula)}) não foi realizada. Você ganhou ${formatarMinutos(minutos)} de reposição de ${IDIOMAS[idioma].nome} para marcar outra aula.`
        : `A reposição (${descricaoAula(aula)}) não foi realizada. Os minutos dela voltaram para você usar em outra aula.`, idioma));
  }
  try {
    await lote.commit();
  } catch (e) {
    console.error(e);
    alert("Não foi possível registrar agora. Tente novamente.");
  }
}

// Volta a aula para "agendada" (de novo em "aulas para confirmar") e tira o
// crédito que ela tinha gerado, se ainda não foi usado
async function desfazerAulaNaoRealizada(aulaId) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  if (!aula) return;
  const lote = db.batch();
  lote.update(db.collection("aulas").doc(aulaId), {
    status: "agendada",
    reposicaoGerada: firebase.firestore.FieldValue.delete(),
    idiomaReposicao: firebase.firestore.FieldValue.delete(),
    minutosReposicaoGerados: firebase.firestore.FieldValue.delete()
  });
  if (aula.reposicaoGerada) {
    const idioma = idiomaValido(aula.idiomaReposicao || aula.idioma);
    const { concedidas, usadas } = creditosDoAluno(aula.alunoId, idioma);
    // Aulas de antes da reposição em minutos geravam 1 crédito (1 hora)
    gravarReposicoesConcedidas(lote, aula.alunoId, idioma, Math.max(usadas, concedidas - (aula.minutosReposicaoGerados || MINUTOS_POR_CREDITO)));
  }
  try {
    await lote.commit();
  } catch (e) {
    console.error(e);
    alert("Não foi possível desfazer agora. Tente novamente em instantes.");
  }
}

async function desfazerConclusaoAula(aulaId) {
  try {
    // Sem o "concluir no fim": senão a aula voltaria a ser concluída sozinha
    await db.collection("aulas").doc(aulaId).update({ status: "agendada", concluirAoTerminar: firebase.firestore.FieldValue.delete() });
  } catch (e) {
    console.error(e);
    alert("Não foi possível desfazer agora. Tente novamente em instantes.");
  }
}

// Meses que o professor pode liberar no formulário: o atual (sempre liberado) e os 6 seguintes
function proximosMesesParaLiberar() {
  const hoje = new Date();
  return Array.from({ length: 6 }, (_, i) => new Date(hoje.getFullYear(), hoje.getMonth() + 1 + i, 1));
}

function chaveMesProfessor(data) {
  return `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, "0")}`;
}

async function carregarConfigAgenda() {
  const snap = await db.collection("usuarios").doc(professorIdAtual)
    .collection("configuracaoAgenda").doc("dados").get();

  configAgendaAtual = snap.exists ? snap.data() : {
    duracaoAulaMinutos: DURACAO_PADRAO_MINUTOS,
    modalidades: [],
    disponibilidade: {}
  };
}

// -------------------- CONFIGURAÇÃO POR IDIOMA --------------------
// O formulário edita um "alvo" de cada vez: a configuração padrão ou a de um
// idioma. O que foi editado em cada alvo fica em rascunhosConfig até salvar
// (null = o idioma usa a configuração padrão).
let rascunhosConfig = {};
let alvoConfig = "padrao";

function camposDeAula(config) {
  const campos = {};
  CAMPOS_CONFIG_POR_IDIOMA.forEach((c) => { if (config && config[c] !== undefined) campos[c] = config[c]; });
  return campos;
}

async function abrirConfigAgenda() {
  await carregarConfigAgenda();
  rascunhosConfig = { padrao: camposDeAula(configAgendaAtual) };
  idiomasAtuaisProfessor.forEach((id) => {
    const propria = configAgendaAtual.porIdioma && configAgendaAtual.porIdioma[id];
    rascunhosConfig[id] = propria ? camposDeAula(propria) : null;
  });
  // Abre no idioma escolhido no topo do painel ("Todos" = configuração padrão)
  alvoConfig = idiomaAtivoProfessor && idiomasAtuaisProfessor.length > 1 ? idiomaAtivoProfessor : "padrao";
  preencherFormularioConfigAgenda();
  document.getElementById("modal-config-agenda").classList.remove("modal-oculto");
}

function montarSeletorAlvoConfig() {
  const wrap = document.getElementById("config-alvo-idioma");
  wrap.hidden = idiomasAtuaisProfessor.length < 2;
  document.getElementById("config-idioma-alvo").innerHTML =
    `<option value="padrao" ${alvoConfig === "padrao" ? "selected" : ""}>Padrão (todos os idiomas)</option>` +
    idiomasAtuaisProfessor.map((id) => `<option value="${id}" ${alvoConfig === id ? "selected" : ""}>${IDIOMAS[id].nome}${rascunhosConfig[id] ? " — horários próprios" : " — usa o padrão"}</option>`).join("");
}

// Mostra o alvo atual: os campos da aula (do idioma, ou do padrão). O que vale para
// todos os idiomas (WhatsApp e meses liberados) aparece sempre — antes ficava só no
// padrão e sumia quando o painel estava num idioma.
function mostrarAlvoConfig() {
  montarSeletorAlvoConfig();
  const ehPadrao = alvoConfig === "padrao";
  const propria = !ehPadrao && !!rascunhosConfig[alvoConfig];
  document.getElementById("config-idioma-proprio-wrap").hidden = ehPadrao;
  document.getElementById("config-idioma-proprio").checked = propria;
  if (!ehPadrao) {
    document.getElementById("config-idioma-proprio-texto").textContent =
      `${IDIOMAS[alvoConfig].nome} tem duração, dias e horários próprios`;
  }
  const usaPadrao = document.getElementById("config-usa-padrao");
  usaPadrao.hidden = ehPadrao || propria;
  usaPadrao.textContent = ehPadrao ? "" : `As aulas de ${IDIOMAS[alvoConfig].nome} seguem a configuração padrão. Marque acima para definir duração, dias e horários só deste idioma.`;
  document.getElementById("config-campos-aula").hidden = !ehPadrao && !propria;
  preencherCamposDeAula(ehPadrao || !propria ? rascunhosConfig.padrao : rascunhosConfig[alvoConfig]);
}

// Lê o alvo atual do formulário para o rascunho. Devolve uma mensagem de erro, se houver.
function guardarAlvoConfig() {
  if (alvoConfig !== "padrao" && !rascunhosConfig[alvoConfig]) return null; // usa o padrão: nada a ler
  const lidos = lerCamposDeAula();
  if (lidos.erro) return alvoConfig === "padrao" ? lidos.erro : `${IDIOMAS[alvoConfig].nome}: ${lidos.erro}`;
  rascunhosConfig[alvoConfig] = lidos.campos;
  return null;
}

function trocarIdiomaDaConfig(novo) {
  const erro = guardarAlvoConfig();
  if (erro) {
    alert(erro);
    document.getElementById("config-idioma-alvo").value = alvoConfig;
    return;
  }
  alvoConfig = novo;
  mostrarAlvoConfig();
}

function alternarConfigPropriaDoIdioma(ligado) {
  // Começa como cópia do padrão (como está agora no formulário do padrão)
  rascunhosConfig[alvoConfig] = ligado ? JSON.parse(JSON.stringify(rascunhosConfig.padrao)) : null;
  mostrarAlvoConfig();
}

function preencherCamposDeAula(config) {
  const c = config || {};
  document.getElementById("config-duracao-aula").value = String(c.duracaoAulaMinutos || DURACAO_PADRAO_MINUTOS);
  document.getElementById("config-intervalo-aula").value = String(c.intervaloMinutos || 0);
  document.getElementById("config-modalidade-online").checked = (c.modalidades || []).includes("online");
  document.getElementById("config-modalidade-presencial").checked = (c.modalidades || []).includes("presencial");
  preencherSemanaDeTrabalho(c.disponibilidade || {}, c.modalidadesPorDia || {});
}

// Duração, intervalo, modalidades e semana de trabalho do formulário: {campos} ou {erro}
function lerCamposDeAula() {
  const duracaoAulaMinutos = Number(document.getElementById("config-duracao-aula").value);
  const intervaloMinutos = Number(document.getElementById("config-intervalo-aula").value) || 0;
  const lida = lerSemanaDeTrabalho();
  if (lida.erro) return { erro: lida.erro };
  // Modo "igual": uma modalidade geral. Modo "dia por dia": cada dia tem a sua, e a
  // geral vira a soma delas (usada onde não houver nada mais específico).
  const modalidadesPorDia = lida.modalidadesPorDia || {};
  const modalidades = lida.modalidadesPorDia
    ? ["online", "presencial"].filter((m) => Object.values(modalidadesPorDia).some((l) => l.includes(m)))
    : modalidadesGeraisDoFormulario();
  if (modalidades.length === 0) return { erro: "Selecione pelo menos uma modalidade de atendimento (online ou presencial)." };
  return { campos: { duracaoAulaMinutos, intervaloMinutos, modalidades, modalidadesPorDia, disponibilidade: lida.disponibilidade } };
}

function fecharConfigAgenda() {
  document.getElementById("modal-config-agenda").classList.add("modal-oculto");
}

function preencherFormularioConfigAgenda() {
  document.getElementById("config-whatsapp").value = configAgendaAtual.whatsapp || "";

  const liberados = configAgendaAtual.mesesLiberados || [];
  const hoje = new Date();
  document.getElementById("config-meses-liberados").innerHTML =
    `<label class="opcao-mes"><input type="checkbox" checked disabled> ${NOMES_MESES[hoje.getMonth()]} (atual)</label>` +
    proximosMesesParaLiberar().map((d) => {
      const chave = chaveMesProfessor(d);
      return `<label class="opcao-mes"><input type="checkbox" class="chk-mes-liberado" value="${chave}" ${liberados.includes(chave) ? "checked" : ""}> ${NOMES_MESES[d.getMonth()]}${d.getFullYear() !== hoje.getFullYear() ? ` de ${d.getFullYear()}` : ""}</label>`;
    }).join("");

  mostrarAlvoConfig();
}

// -------------------- SEMANA DE TRABALHO (configurar disponibilidade) --------------------
// Dois jeitos de configurar a semana:
// - "igual": marca os dias em que trabalha e cadastra os períodos uma vez só
//   (ex: 08:00–12:00 e 14:00–18:00), que valem para todos os dias marcados;
// - "dia": períodos diferentes em cada dia da semana.
// Os dois gravam o mesmo formato: disponibilidade[dia] = [{inicio, fim}, ...].

const PERIODOS_PADRAO_NOVOS = [{ inicio: "08:00", fim: "12:00" }, { inicio: "14:00", fim: "18:00" }];
const DIAS_PADRAO_NOVOS = ["seg", "ter", "qua", "qui", "sex"];
let modoSemana = "igual";

function linhaPeriodoHtml(periodo) {
  return `
    <div class="linha-periodo">
      <input type="time" class="periodo-inicio" value="${escapeHtml(periodo.inicio)}" aria-label="Início do período">
      <span>até</span>
      <input type="time" class="periodo-fim" value="${escapeHtml(periodo.fim)}" aria-label="Fim do período">
      <button type="button" class="excluir remover-periodo" title="Remover período" aria-label="Remover período" onclick="removerPeriodo(this)">${icone("x")}</button>
    </div>`;
}

function listaPeriodos(grupo) {
  return document.querySelector(`#modal-config-agenda .lista-periodos[data-grupo="${grupo}"]`);
}

function preencherListaPeriodos(grupo, periodos) {
  listaPeriodos(grupo).innerHTML = periodos.map(linhaPeriodoHtml).join("");
}

function adicionarPeriodo(grupo) {
  const lista = listaPeriodos(grupo);
  const atuais = lerPeriodosBrutos(grupo);
  // Sugere um período 1 h depois do último (ex: depois de 14–18, sugere 19–22)
  const ultimo = atuais[atuais.length - 1];
  const inicio = ultimo && ultimo.fim && ultimo.fim <= "20:00" ? somarMinutos(ultimo.fim, 60) : "08:00";
  const fim = inicio === "08:00" ? "12:00" : (minutosDoHorario(inicio) + 180 >= 24 * 60 ? "23:30" : somarMinutos(inicio, 180));
  lista.insertAdjacentHTML("beforeend", linhaPeriodoHtml({ inicio, fim }));
}

function removerPeriodo(botao) {
  botao.closest(".linha-periodo").remove();
}

function lerPeriodosBrutos(grupo) {
  return Array.from(listaPeriodos(grupo).querySelectorAll(".linha-periodo")).map((linha) => ({
    inicio: linha.querySelector(".periodo-inicio").value,
    fim: linha.querySelector(".periodo-fim").value
  }));
}

// Lê e valida os períodos de um grupo: em ordem, sem horário vazio, início antes do
// fim e sem um período invadindo o outro
function lerPeriodos(grupo, nomeDoGrupo) {
  const periodos = lerPeriodosBrutos(grupo).sort((a, b) => a.inicio.localeCompare(b.inicio));
  for (const p of periodos) {
    if (!p.inicio || !p.fim || p.inicio >= p.fim) {
      return { erro: `${nomeDoGrupo}: cada período precisa de início e fim, com o início antes do fim.` };
    }
  }
  for (let i = 1; i < periodos.length; i++) {
    if (periodos[i].inicio < periodos[i - 1].fim) {
      return { erro: `${nomeDoGrupo}: os períodos ${periodos[i - 1].inicio}–${periodos[i - 1].fim} e ${periodos[i].inicio}–${periodos[i].fim} se sobrepõem.` };
    }
  }
  return { periodos };
}

function diasMarcados() {
  return Array.from(document.querySelectorAll("#config-dias-trabalho .dia-trabalho[aria-pressed='true']")).map((b) => b.dataset.dia);
}

function alternarDiaTrabalho(botao) {
  botao.setAttribute("aria-pressed", String(botao.getAttribute("aria-pressed") !== "true"));
}

// Abre o formulário no modo que representa a configuração salva: "igual" quando
// todos os dias de trabalho têm os mesmos períodos, senão "dia por dia"
function modalidadesGeraisDoFormulario() {
  const m = [];
  if (document.getElementById("config-modalidade-online").checked) m.push("online");
  if (document.getElementById("config-modalidade-presencial").checked) m.push("presencial");
  return m;
}

function preencherSemanaDeTrabalho(disponibilidade, modalidadesPorDia) {
  const diasComHorario = DIAS_SEMANA.filter((d) => (disponibilidade[d] || []).length);
  // Cada dia "diferente" (períodos ou modalidades) força o modo "dia por dia"
  const gerais = modalidadesGeraisDoFormulario();
  const modalidadesDe = (d) => (modalidadesPorDia[d] && modalidadesPorDia[d].length ? modalidadesPorDia[d] : gerais);
  const assinaturas = new Set(diasComHorario.map((d) =>
    JSON.stringify([disponibilidade[d], [...modalidadesDe(d)].sort()])));
  const modalidadesDiferentes = diasComHorario.some((d) => JSON.stringify([...modalidadesDe(d)].sort()) !== JSON.stringify([...gerais].sort()));
  const novo = diasComHorario.length === 0;
  const dias = novo ? DIAS_PADRAO_NOVOS : diasComHorario;
  const periodosGerais = novo ? PERIODOS_PADRAO_NOVOS : disponibilidade[diasComHorario[0]];

  document.getElementById("config-dias-trabalho").innerHTML = DIAS_SEMANA.map((d) => `
    <button type="button" class="dia-trabalho" data-dia="${d}" aria-pressed="${dias.includes(d)}" onclick="alternarDiaTrabalho(this)">${NOMES_DIAS_SEMANA[d].slice(0, 3)}</button>`).join("");
  preencherListaPeriodos("geral", periodosGerais);
  preencherDiaPorDia(novo ? {} : disponibilidade, periodosGerais, modalidadesPorDia);
  mudarModoSemana(assinaturas.size > 1 || modalidadesDiferentes ? "dia" : "igual", true);
}

function preencherDiaPorDia(disponibilidade, periodosSugeridos, modalidadesPorDia) {
  const gerais = modalidadesGeraisDoFormulario();
  document.getElementById("config-dias-semana").innerHTML = DIAS_SEMANA.map((dia) => {
    const periodos = disponibilidade[dia] || [];
    const trabalha = periodos.length > 0;
    const modalidades = (modalidadesPorDia && modalidadesPorDia[dia] && modalidadesPorDia[dia].length)
      ? modalidadesPorDia[dia] : (gerais.length ? gerais : ["online"]);
    return `
      <div class="dia-config-grupo">
        <label class="chk-periodo-label">
          <input type="checkbox" class="chk-dia-trabalha" data-dia="${dia}" ${trabalha ? "checked" : ""} onchange="this.closest('.dia-config-grupo').classList.toggle('dia-de-folga', !this.checked)">
          <span class="dia-config-titulo">${NOMES_DIAS_SEMANA[dia]}</span>
        </label>
        <div class="periodos-do-dia">
          <div class="lista-periodos" data-grupo="${dia}">${(trabalha ? periodos : periodosSugeridos).map(linhaPeriodoHtml).join("")}</div>
          <button type="button" class="link-trocar" onclick="adicionarPeriodo('${dia}')">+ Adicionar período</button>
          <div class="modalidades-semana">
            <span>Atende:</span>
            <label><input type="checkbox" class="chk-modalidade-semana" data-dia="${dia}" value="online" ${modalidades.includes("online") ? "checked" : ""}> Online</label>
            <label><input type="checkbox" class="chk-modalidade-semana" data-dia="${dia}" value="presencial" ${modalidades.includes("presencial") ? "checked" : ""}> Presencial</label>
          </div>
        </div>
      </div>`;
  }).join("");
  document.querySelectorAll("#config-dias-semana .chk-dia-trabalha").forEach((chk) => {
    chk.closest(".dia-config-grupo").classList.toggle("dia-de-folga", !chk.checked);
  });
}

// Troca entre os dois modos levando junto o que já foi preenchido
function mudarModoSemana(modo, inicial) {
  if (!inicial && modo !== modoSemana) {
    if (modo === "dia") {
      const geral = lerPeriodosBrutos("geral");
      const marcados = diasMarcados();
      const disp = {};
      marcados.forEach((d) => { disp[d] = geral; });
      preencherDiaPorDia(disp, geral, {});
    } else {
      const disp = {};
      DIAS_SEMANA.forEach((d) => {
        if (document.querySelector(`.chk-dia-trabalha[data-dia="${d}"]`).checked) disp[d] = lerPeriodosBrutos(d);
      });
      const primeiro = DIAS_SEMANA.find((d) => disp[d]);
      if (primeiro) preencherListaPeriodos("geral", disp[primeiro]);
      document.querySelectorAll("#config-dias-trabalho .dia-trabalho").forEach((b) => {
        b.setAttribute("aria-pressed", String(!!disp[b.dataset.dia]));
      });
      // Volta pro horário único: a modalidade geral passa a ser a soma das dos dias
      const usadas = new Set(modalidadesMarcadasPorDia(Object.keys(disp)).flat());
      if (usadas.size) {
        document.getElementById("config-modalidade-online").checked = usadas.has("online");
        document.getElementById("config-modalidade-presencial").checked = usadas.has("presencial");
      }
    }
  }
  modoSemana = modo;
  document.getElementById("config-semana-igual").hidden = modo !== "igual";
  document.getElementById("config-dias-semana").hidden = modo !== "dia";
  document.getElementById("btn-modo-igual").classList.toggle("ativa", modo === "igual");
  document.getElementById("btn-modo-dia").classList.toggle("ativa", modo === "dia");
  // No "dia por dia", online/presencial é escolhido em cada dia
  document.getElementById("config-modalidades-gerais").hidden = modo === "dia";
  document.getElementById("dica-modalidades-por-dia").hidden = modo !== "dia";
}

function modalidadesMarcadasPorDia(dias) {
  return dias.map((d) => Array.from(document.querySelectorAll(`.chk-modalidade-semana[data-dia="${d}"]:checked`)).map((c) => c.value));
}

// Monta disponibilidade[dia] a partir do formulário, no modo em uso
function lerSemanaDeTrabalho() {
  const disponibilidade = {};
  const modalidadesPorDia = {};
  if (modoSemana === "igual") {
    const dias = diasMarcados();
    if (!dias.length) return { erro: "Marque pelo menos um dia em que você trabalha." };
    const lidos = lerPeriodos("geral", "Períodos de trabalho");
    if (lidos.erro) return lidos;
    if (!lidos.periodos.length) return { erro: "Adicione pelo menos um período de trabalho." };
    dias.forEach((d) => { disponibilidade[d] = lidos.periodos; });
  } else {
    for (const dia of DIAS_SEMANA) {
      if (!document.querySelector(`.chk-dia-trabalha[data-dia="${dia}"]`).checked) continue;
      const lidos = lerPeriodos(dia, NOMES_DIAS_SEMANA[dia]);
      if (lidos.erro) return lidos;
      if (!lidos.periodos.length) return { erro: `${NOMES_DIAS_SEMANA[dia]}: adicione um período ou desmarque o dia.` };
      const [modalidades] = modalidadesMarcadasPorDia([dia]);
      if (!modalidades.length) return { erro: `${NOMES_DIAS_SEMANA[dia]}: marque se atende online, presencial ou os dois.` };
      disponibilidade[dia] = lidos.periodos;
      modalidadesPorDia[dia] = modalidades;
    }
    if (!Object.keys(disponibilidade).length) return { erro: "Marque pelo menos um dia em que você trabalha." };
    return { disponibilidade, modalidadesPorDia };
  }
  return { disponibilidade };
}

// Habilita/desabilita os campos de horário do período conforme o checkbox dele
function alternarPeriodoConfig(checkbox) {
  const linha = checkbox.closest(".linha-periodo-config");
  linha.querySelectorAll('input[type="time"]').forEach((input) => {
    input.disabled = !checkbox.checked;
  });
}

async function salvarConfigAgenda() {
  const erro = guardarAlvoConfig();
  if (erro) {
    alert(erro);
    return;
  }

  const whatsapp = document.getElementById("config-whatsapp").value.trim();
  if (!whatsappValido(whatsapp)) {
    alert(AVISO_WHATSAPP_INVALIDO);
    return;
  }
  const mesesLiberados = Array.from(document.querySelectorAll(".chk-mes-liberado:checked")).map((c) => c.value);
  const porIdioma = {};
  idiomasAtuaisProfessor.forEach((id) => { if (rascunhosConfig[id]) porIdioma[id] = rascunhosConfig[id]; });
  // Idiomas que o professor deixou de ensinar guardam a configuração própria, caso volte a ensinar
  Object.keys((configAgendaAtual && configAgendaAtual.porIdioma) || {}).forEach((id) => {
    if (!idiomasAtuaisProfessor.includes(id)) porIdioma[id] = configAgendaAtual.porIdioma[id];
  });
  const dados = { ...rascunhosConfig.padrao, whatsapp, mesesLiberados, porIdioma };
  // Grava o documento inteiro: as mensagens do WhatsApp (salvas em Configurações) vão junto
  if (configAgendaAtual && configAgendaAtual.mensagensWhatsapp) dados.mensagensWhatsapp = configAgendaAtual.mensagensWhatsapp;
  try {
    await db.collection("usuarios").doc(professorIdAtual)
      .collection("configuracaoAgenda").doc("dados").set(dados);
  } catch (e) {
    console.error(e);
    alert("Não foi possível salvar a disponibilidade. Tente novamente.");
    return;
  }

  configAgendaAtual = dados;
  preencherWhatsappConfiguracoes();
  fecharConfigAgenda();
  montarCalendarioProfessor();
  renderizarHorariosMarcarAula();
}

// -------------------- WHATSAPP DO PROFESSOR --------------------
// Número para onde o aluno manda a confirmação ao marcar uma aula (e o aviso ao
// cancelar). Fica em configuracaoAgenda/dados e aparece em dois lugares: na aba
// Configurações e em "Configurar disponibilidade".

const AVISO_WHATSAPP_INVALIDO = "WhatsApp inválido — use DDD + número (ex: 11 91234-5678), ou deixe em branco.";

function whatsappValido(texto) {
  const digitos = apenasDigitos(texto);
  return !texto || (digitos.length >= 10 && digitos.length <= 13);
}

// -------------------- MENSAGENS DO WHATSAPP --------------------
// O professor troca o texto de cada mensagem pronta (ver MENSAGENS_WHATSAPP em
// util.js). Campo vazio = volta ao texto padrão.

const EXEMPLO_MENSAGEM = { aluno: "Ana", data: "2026-11-10", hora: "14:00", modalidade: "online", idioma: "en", reposicao: false };

function montarMensagensWhatsapp() {
  const area = document.getElementById("mensagens-whatsapp");
  if (!area) return;
  area.innerHTML = Object.keys(MENSAGENS_WHATSAPP).map((tipo) => `
    <div class="campo-mensagem-whatsapp">
      <label for="mensagem-${tipo}">${MENSAGENS_WHATSAPP[tipo].nome}</label>
      <textarea id="mensagem-${tipo}" data-tipo="${tipo}" rows="8" oninput="mostrarPreviaMensagem('${tipo}')">${escapeHtml(modeloMensagemWhatsapp(configAgendaAtual, tipo))}</textarea>
      <div class="acoes-mensagem-whatsapp">
        <button type="button" class="link-trocar" onclick="restaurarMensagemPadrao('${tipo}')">Voltar ao texto padrão</button>
      </div>
      <div class="previa-mensagem"><span class="rotulo-previa">Exemplo:</span><pre id="previa-${tipo}"></pre></div>
    </div>`).join("");
  Object.keys(MENSAGENS_WHATSAPP).forEach(mostrarPreviaMensagem);
}

function mostrarPreviaMensagem(tipo) {
  const campo = document.getElementById(`mensagem-${tipo}`);
  document.getElementById(`previa-${tipo}`).textContent = preencherMensagemWhatsapp(campo.value || MENSAGENS_WHATSAPP[tipo].padrao,
    dadosDaMensagemWhatsapp({ ...EXEMPLO_MENSAGEM, mostrarIdioma: idiomasAtuaisProfessor.length > 1 }));
}

function restaurarMensagemPadrao(tipo) {
  document.getElementById(`mensagem-${tipo}`).value = MENSAGENS_WHATSAPP[tipo].padrao;
  mostrarPreviaMensagem(tipo);
}

async function salvarMensagensWhatsapp() {
  const status = document.getElementById("status-mensagens-whatsapp");
  const mensagensWhatsapp = {};
  Object.keys(MENSAGENS_WHATSAPP).forEach((tipo) => {
    const texto = document.getElementById(`mensagem-${tipo}`).value.trim().slice(0, 1000);
    // Igual ao padrão (ou vazio) não é guardado: se o padrão melhorar, o professor ganha junto
    if (texto && texto !== MENSAGENS_WHATSAPP[tipo].padrao) mensagensWhatsapp[tipo] = texto;
  });
  try {
    // Sem "merge" no campo: o mapa inteiro é trocado (um texto que voltou ao padrão sai)
    await db.collection("usuarios").doc(professorIdAtual).collection("configuracaoAgenda").doc("dados")
      .set({ mensagensWhatsapp }, { mergeFields: ["mensagensWhatsapp"] });
    configAgendaAtual = { ...configAgendaAtual, mensagensWhatsapp };
    status.textContent = "Mensagens salvas!";
    setTimeout(() => (status.textContent = ""), 2000);
  } catch (e) {
    console.error(e);
    status.textContent = "Não foi possível salvar agora. Tente novamente.";
  }
}

function preencherWhatsappConfiguracoes() {
  const campo = document.getElementById("input-whatsapp-professor");
  if (campo) campo.value = (configAgendaAtual && configAgendaAtual.whatsapp) || "";
  const aviso = document.getElementById("aviso-sem-whatsapp");
  if (aviso) aviso.hidden = !!(configAgendaAtual && configAgendaAtual.whatsapp);
}

async function salvarWhatsappProfessor() {
  const whatsapp = document.getElementById("input-whatsapp-professor").value.trim();
  const status = document.getElementById("status-whatsapp-professor");
  if (!whatsappValido(whatsapp)) {
    status.textContent = AVISO_WHATSAPP_INVALIDO;
    return;
  }
  try {
    // merge: o resto da configuração da agenda continua como está
    await db.collection("usuarios").doc(professorIdAtual)
      .collection("configuracaoAgenda").doc("dados").set({ whatsapp }, { merge: true });
    configAgendaAtual = { ...configAgendaAtual, whatsapp };
    preencherWhatsappConfiguracoes();
    status.textContent = "Salvo!";
    setTimeout(() => (status.textContent = ""), 1500);
  } catch (e) {
    console.error(e);
    status.textContent = "Não foi possível salvar agora. Tente novamente.";
  }
}

// -------------------- AGENDA: PRÓXIMAS AULAS (todas) --------------------

function legendaModalidade(modalidade) {
  return modalidade === "online" ? "Online" : "Presencial";
}

// "Em andamento": aula agendada entre o início e o fim do horário dela
function aulaEmAndamento(a, agora) {
  const momento = agora || new Date();
  return a.status === "agendada" && inicioDaAula(a) <= momento && fimDaAula(a) > momento;
}

// Status para mostrar na tela (com o "em andamento", que não é gravado)
function statusExibido(a) {
  return aulaEmAndamento(a) ? "em-andamento" : a.status;
}

function legendaStatusAula(status) {
  if (status === "em-andamento") return "Em andamento";
  if (status === "concluida") return "Concluída";
  if (status === "cancelada") return "Cancelada";
  if (status === "pendente") return "Aguardando aprovação";
  if (status === "recusada") return "Reposição recusada";
  if (status === "nao-realizada") return "Não realizada";
  return "Agendada";
}

// Botões de uma aula nas listas: concluir/cancelar, ou aprovar/recusar um pedido
function acoesAulaHtml(a) {
  if (a.status === "agendada") return `
        <div class="aula-acoes">
          <button class="btn btn-secundario btn-mini" onclick="abrirEditarAula('${a.id}')">Editar</button>
          <button class="btn btn-secundario" style="padding:0.35em 0.8em; font-size:0.8rem;" onclick="concluirAula('${a.id}')">Concluir</button>
          <button class="excluir" onclick="cancelarAulaComoProfessor('${a.id}')">Cancelar</button>
        </div>`;
  if (a.status === "pendente") return `
        <div class="aula-acoes">
          <button class="btn btn-primario btn-mini" onclick="aprovarPedidoReposicao('${a.id}')">Aprovar</button>
          <button class="excluir" onclick="recusarPedidoReposicao('${a.id}')">Recusar</button>
        </div>`;
  if (a.status === "nao-realizada") return `
        <div class="aula-acoes">
          <button class="btn btn-secundario btn-mini" onclick="abrirEditarAula('${a.id}')">Editar</button>
          <button class="btn btn-secundario btn-mini" onclick="desfazerAulaNaoRealizada('${a.id}')">Desfazer</button>
        </div>`;
  if (a.status === "concluida") return `
        <div class="aula-acoes">
          <button class="btn btn-secundario btn-mini" onclick="abrirEditarAula('${a.id}')">Editar</button>
        </div>`;
  return "";
}

// Desenha o calendário de mês da agenda do professor: cada dia mostra se é
// dia de atendimento (conforme a disponibilidade configurada) e quantas aulas
// já estão marcadas nele. Clicar num dia abre a lista de aulas daquele dia.
function montarCalendarioProfessor() {
  const container = document.getElementById("calendario-professor");
  if (!container || !mesCalendarioProfessor) return;

  const hojeIso = dataDeHojeISO();
  const ano = mesCalendarioProfessor.getFullYear();
  const mes = mesCalendarioProfessor.getMonth();
  const primeiroDoMes = new Date(ano, mes, 1);
  const diasNoMes = new Date(ano, mes + 1, 0).getDate();
  const offsetInicio = primeiroDoMes.getDay();
  // Dias de atendimento do idioma escolhido no topo; em "Todos", de qualquer idioma
  const idiomasDoCalendario = idiomaAtivoProfessor ? [idiomaAtivoProfessor] : idiomasAtuaisProfessor;
  const disponibilidade = {};
  idiomasDoCalendario.forEach((id) => {
    const disp = (configDoIdioma(configAgendaAtual, id) || {}).disponibilidade || {};
    Object.keys(disp).forEach((dia) => { if ((disp[dia] || []).length) disponibilidade[dia] = disp[dia]; });
  });
  const prefixoMes = `${ano}-${String(mes + 1).padStart(2, "0")}`;

  const contagemPorDia = {};
  const idiomasPorDia = {}; // {data: [códigos de idioma das aulas agendadas nesse dia]}
  aulasCache.filter(noFiltroAgenda).forEach((a) => {
    // Concluídas também: num mês que já passou, mostram os dias em que houve aula
    if (["agendada", "pendente", "concluida"].includes(a.status) && a.data.startsWith(prefixoMes)) {
      contagemPorDia[a.data] = (contagemPorDia[a.data] || 0) + 1;
      (idiomasPorDia[a.data] = idiomasPorDia[a.data] || new Set()).add(idiomaValido(a.idioma));
    }
  });
  const variosIdiomas = idiomasAtuaisProfessor.length > 1;

  const celulas = [];
  for (let i = 0; i < offsetInicio; i++) celulas.push(`<div class="cal-day cal-empty"></div>`);
  const diasComNota = new Set(
    Object.values(anotacoesAgendaCache).filter((n) => n.texto && n.data && n.tipo !== "compromisso").map((n) => n.data)
  );
  const diasComCompromisso = new Set(
    Object.values(anotacoesAgendaCache).filter((n) => n.tipo === "compromisso" && n.data).map((n) => n.data)
  );

  for (let dia = 1; dia <= diasNoMes; dia++) {
    const dataIso = chaveDataISO(new Date(ano, mes, dia));
    const diaSemana = DIAS_SEMANA[new Date(ano, mes, dia).getDay()];
    const override = overridesAgendaCache[dataIso];
    const atende = override
      ? !override.fechado && (override.blocos || []).length > 0
      : !!(disponibilidade[diaSemana] && disponibilidade[diaSemana].length > 0);
    const passou = dataIso < hojeIso;
    const hoje = dataIso === hojeIso;
    const contagem = contagemPorDia[dataIso] || 0;
    const selecionado = dataIso === diaSelecionadoProfessor;

    const classes = ["cal-day"];
    if (passou) classes.push("is-past");
    else if (atende) classes.push("is-workday");
    else classes.push("is-off");
    if (hoje) classes.push("is-today");
    if (contagem > 0) classes.push("has-appts");
    if (override) classes.push("is-override");
    if (selecionado) classes.push("is-selected");
    const temNota = diasComNota.has(dataIso);

    celulas.push(`
      <div class="${classes.join(" ")}" data-calday="${dataIso}">
        <span class="cal-num">${dia}</span>
        ${contagem > 0 ? `<span class="cal-dot">${contagem}</span>` : ""}
        ${temNota ? `<span class="cal-nota" title="Tem anotação">${icone("pencil")}</span>` : ""}
        ${diasComCompromisso.has(dataIso) ? `<span class="cal-compromisso" title="Tem compromisso">${icone("bell")}</span>` : ""}
        ${variosIdiomas && idiomasPorDia[dataIso] ? `<span class="cal-idiomas">${[...idiomasPorDia[dataIso]].map((id) => `<i style="background:${IDIOMAS[id].cor}" title="${IDIOMAS[id].nome}"></i>`).join("")}</span>` : ""}
      </div>
    `);
  }

  const hojeReal = new Date();
  const eMesAtual = ano === hojeReal.getFullYear() && mes === hojeReal.getMonth();

  // Estrutura fixa criada só uma vez: a grade do mês e o painel de detalhe do
  // dia vivem em containers IRMÃOS independentes. Se cada re-render (aula
  // nova chegando, etc.) recriasse os dois juntos, o editor de disponibilidade
  // dentro do painel de detalhe perderia qualquer edição ainda não salva toda
  // vez que algo não relacionado a ele mudasse.
  if (!document.getElementById("grade-calendario-professor")) {
    container.innerHTML = `
      <div id="grade-calendario-professor"></div>
      <div id="detalhe-dia-professor"></div>
    `;
  }

  document.getElementById("grade-calendario-professor").innerHTML = `
    <div class="cal-wrap cal-wrap-professor">
      <div class="cal-head">
        <div class="cal-nav"><button type="button" id="btn-cal-prof-anterior" aria-label="Mês anterior">${icone("chevron-left")}</button></div>
        <div class="cal-title">${NOMES_MESES[mes]} de ${ano}${eMesAtual ? "" : ` <button type="button" class="link-trocar" id="btn-cal-prof-hoje">voltar para hoje</button>`}</div>
        <div class="cal-nav"><button type="button" id="btn-cal-prof-proximo" aria-label="Próximo mês">${icone("chevron-right")}</button></div>
      </div>
      <div class="cal-dow">${NOMES_DIAS_SEMANA_CURTO.map((d) => `<span>${d}</span>`).join("")}</div>
      <div class="cal-grid">${celulas.join("")}</div>
      <div class="cal-legend">
        <span><span class="dot dot-hoje"></span> Hoje</span>
        <span><span class="dot dot-selecionado"></span> Dia escolhido</span>
        <span><span class="dot dot-atende"></span> Atende nesse dia</span>
        <span><span class="dot dot-tem-aula"></span> Tem aula</span>
        <span><span class="dot dot-nao-atende"></span> Não atende</span>
        <span><span class="dot dot-ajustado"></span> Horário ajustado só nesse dia</span>
        <span><span class="legenda-nota">${icone("pencil")}</span> Tem anotação</span>
        <span><span class="legenda-compromisso">${icone("bell")}</span> Compromisso</span>
        ${variosIdiomas ? idiomasAtuaisProfessor.map((id) => `<span><i class="dot" style="background:${IDIOMAS[id].cor}"></i> Aula de ${IDIOMAS[id].nome}</span>`).join("") : ""}
      </div>
    </div>
  `;

  document.getElementById("btn-cal-prof-anterior").onclick = () => {
    mesCalendarioProfessor = new Date(ano, mes - 1, 1);
    diaSelecionadoProfessor = null;
    montarCalendarioProfessor();
  };
  const voltarHoje = document.getElementById("btn-cal-prof-hoje");
  if (voltarHoje) voltarHoje.onclick = () => {
    mesCalendarioProfessor = new Date(hojeReal.getFullYear(), hojeReal.getMonth(), 1);
    diaSelecionadoProfessor = null;
    montarCalendarioProfessor();
  };
  document.getElementById("btn-cal-prof-proximo").onclick = () => {
    mesCalendarioProfessor = new Date(ano, mes + 1, 1);
    diaSelecionadoProfessor = null;
    montarCalendarioProfessor();
  };
  document.querySelectorAll("#grade-calendario-professor [data-calday]").forEach((celula) => {
    celula.onclick = () => {
      const dataIso = celula.dataset.calday;
      diaSelecionadoProfessor = diaSelecionadoProfessor === dataIso ? null : dataIso;
      montarCalendarioProfessor();
    };
  });

  renderizarDetalheDiaProfessor();
  renderizarResumoDoMes(ano, mes, prefixoMes);
}

function duracaoDaAulaMinutos(a) {
  const minutos = minutosDoHorario(a.horaFim || a.horaInicio) - minutosDoHorario(a.horaInicio);
  return minutos > 0 ? minutos : 0;
}

function formatarHorasDeAula(minutos) {
  const h = Math.floor(minutos / 60), m = minutos % 60;
  if (!h) return `${m} min`;
  return m ? `${h}h ${m}min` : `${h}h`;
}

// Resumo do mês aberto no calendário (respeita o idioma escolhido no topo):
// aulas realizadas, marcadas, canceladas, não realizadas, horas dadas e os
// alunos com mais aulas no mês.
function renderizarResumoDoMes(ano, mes, prefixoMes) {
  const container = document.getElementById("resumo-mes-professor");
  if (!container) return;
  const agora = new Date();
  const doMes = aulasCache.filter(noFiltroAgenda).filter((a) => (a.data || "").startsWith(prefixoMes) && !a.remarcadaPara);
  const realizadas = doMes.filter((a) => a.status === "concluida");
  const aindaVao = doMes.filter((a) => (a.status === "agendada" && fimDaAula(a) > agora) || a.status === "pendente");
  const paraConfirmar = doMes.filter((a) => a.status === "agendada" && fimDaAula(a) <= agora);
  const canceladas = doMes.filter((a) => a.status === "cancelada");
  const naoRealizadas = doMes.filter((a) => a.status === "nao-realizada");
  const reposicoes = doMes.filter((a) => a.reposicao && ["concluida", "agendada", "pendente"].includes(a.status));
  const minutosDados = realizadas.reduce((total, a) => total + duracaoDaAulaMinutos(a), 0);
  const previstas = realizadas.length + aindaVao.length + paraConfirmar.length;

  const porAluno = {};
  [...realizadas, ...aindaVao, ...paraConfirmar].forEach((a) => {
    const chave = a.alunoId || a.alunoNome;
    porAluno[chave] = porAluno[chave] || { nome: a.alunoNome || "Aluno", qtd: 0 };
    porAluno[chave].qtd++;
  });
  const ranking = Object.values(porAluno).sort((x, y) => y.qtd - x.qtd || x.nome.localeCompare(y.nome)).slice(0, 3);
  const pct = previstas ? Math.round((realizadas.length / previstas) * 100) : 0;
  const deIdioma = idiomaAtivoProfessor ? ` · ${IDIOMAS[idiomaAtivoProfessor].nome}` : "";
  const numero = (valor, rotulo, classe = "") => `
    <div class="numero-resumo ${classe}"><strong>${valor}</strong><span>${rotulo}</span></div>`;

  container.innerHTML = `
    <h2 class="titulo-secao">Resumo de ${NOMES_MESES[mes].toLowerCase()}${deIdioma}</h2>
    ${previstas || canceladas.length || naoRealizadas.length ? `
      <div class="progresso-mes" role="img" aria-label="${realizadas.length} de ${previstas} aulas realizadas">
        <div class="barra-progresso-mes"><span style="width:${pct}%"></span></div>
        <span>${realizadas.length} de ${previstas} ${previstas === 1 ? "aula realizada" : "aulas realizadas"}</span>
      </div>
      <div class="numeros-resumo">
        ${numero(realizadas.length, realizadas.length === 1 ? "realizada" : "realizadas", "tom-ok")}
        ${numero(aindaVao.length, aindaVao.length === 1 ? "marcada" : "marcadas")}
        ${numero(formatarHorasDeAula(minutosDados), "de aula dada")}
        ${numero(Object.keys(porAluno).length, Object.keys(porAluno).length === 1 ? "aluno com aula" : "alunos com aula")}
      </div>
      <ul class="lista-resumo">
        ${paraConfirmar.length ? `<li class="tom-alerta"><span>Para confirmar</span><strong>${paraConfirmar.length}</strong></li>` : ""}
        <li><span>Reposições</span><strong>${reposicoes.length}</strong></li>
        <li><span>Canceladas</span><strong>${canceladas.length}</strong></li>
        <li><span>Não realizadas</span><strong>${naoRealizadas.length}</strong></li>
      </ul>
      ${ranking.length ? `
        <h3 class="subtitulo-resumo">Mais aulas no mês</h3>
        <ol class="ranking-resumo">
          ${ranking.map((r) => `
            <li><span class="avatar-aluno" aria-hidden="true">${escapeHtml(iniciaisDoNome(r.nome))}</span>
              <span class="nome-ranking">${escapeHtml(r.nome)}</span>
              <strong>${r.qtd} ${r.qtd === 1 ? "aula" : "aulas"}</strong></li>`).join("")}
        </ol>` : ""}
    ` : `<p class="vazio-inline">Nenhuma aula neste mês ainda.</p>`}
    <p class="dica-resumo">Clique num dia do calendário para ver as aulas dele.</p>`;
}

// "Fingerprint" do override salvo de um dia — usado só pra saber se o editor
// precisa ser reconstruído, não pra decidir disponibilidade.
function assinaturaOverride(dataIso) {
  return JSON.stringify(overridesAgendaCache[dataIso] || null);
}

// Lista as aulas do dia selecionado no calendário, e o editor de disponibilidade
// logo abaixo. Os dois são atualizados de forma independente: a lista de aulas
// pode mudar em tempo real a qualquer momento (outro aluno marcando/cancelando
// aula), mas isso não pode apagar um ajuste de horário que o professor ainda
// esteja digitando e não salvou — por isso o editor só é reconstruído quando o
// dia selecionado muda ou quando o override salvo dele muda de verdade.
function renderizarDetalheDiaProfessor() {
  const container = document.getElementById("detalhe-dia-professor");
  if (!container) return;
  if (!diaSelecionadoProfessor) {
    container.innerHTML = "";
    diaEditorRenderizadoPara = null;
    return;
  }

  const mudouDeDia = diaEditorRenderizadoPara !== diaSelecionadoProfessor
    || !document.getElementById("lista-aulas-dia-professor");
  if (mudouDeDia) {
    container.innerHTML = `
      <div class="detalhe-dia-professor-conteudo">
        <div class="cabecalho-dia-professor">
          <h3 id="titulo-dia-professor" style="font-size:0.95rem;"></h3>
          <div class="acoes-cabecalho-dia">
            <button class="btn btn-secundario btn-mini" onclick="abrirMarcarAula('', diaSelecionadoProfessor)">Marcar aula neste dia</button>
            <button class="btn btn-secundario btn-mini" id="btn-copiar-aulas-dia" onclick="abrirCopiarAulas(diaSelecionadoProfessor)">${icone("copy")} Copiar aulas deste dia</button>
          </div>
        </div>
        <div id="lista-aulas-dia-professor"></div>
        <div class="compromissos-dia-professor">
          <h4>${icone("bell")} Compromissos (só você vê)</h4>
          <div id="lista-compromissos-dia"></div>
          <form class="form-compromisso" onsubmit="event.preventDefault(); adicionarCompromisso();">
            <input type="text" id="compromisso-texto" placeholder="Ex: médico, reunião, viagem..." maxlength="200" required>
            <div class="horas-compromisso">
              <label>Das <input type="time" id="compromisso-inicio"></label>
              <label>às <input type="time" id="compromisso-fim"></label>
            </div>
            <button type="submit" class="btn btn-secundario btn-mini" id="btn-adicionar-compromisso">Adicionar compromisso</button>
          </form>
          <p class="dica-compromisso">Sem horário, vale para o dia todo. Com horário, você recebe o lembrete antes (se os lembretes estiverem ligados). Para os alunos não marcarem aula nesse horário, ajuste o horário do dia logo abaixo.</p>
          <p class="status-msg" id="status-compromisso"></p>
        </div>
        <div id="anotacoes-dia-wrap"></div>
        <div id="editor-dia-professor-wrap"></div>
      </div>
    `;
    ultimaAssinaturaAnotacoes = null;
  }

  document.getElementById("titulo-dia-professor").textContent = formatarDataBR(diaSelecionadoProfessor);
  document.getElementById("lista-aulas-dia-professor").innerHTML = montarListaAulasDia(diaSelecionadoProfessor);
  document.getElementById("lista-compromissos-dia").innerHTML = montarListaCompromissos(diaSelecionadoProfessor);

  // Anotações: só reconstrói quando muda o conjunto de aulas do dia ou algo salvo;
  // o que está digitado e não salvo é preservado em rascunhosAnotacoes.
  const assinaturaNotas = assinaturaAnotacoesDia(diaSelecionadoProfessor);
  if (assinaturaNotas !== ultimaAssinaturaAnotacoes) {
    document.getElementById("anotacoes-dia-wrap").innerHTML = montarAnotacoesDia(diaSelecionadoProfessor);
    ultimaAssinaturaAnotacoes = assinaturaNotas;
  }

  const assinaturaAtual = assinaturaOverride(diaSelecionadoProfessor);
  if (mudouDeDia || assinaturaAtual !== ultimaAssinaturaEditor) {
    document.getElementById("editor-dia-professor-wrap").innerHTML = montarEditorDisponibilidadeDia();
    const chkFechado = document.getElementById("chk-dia-fechado");
    chkFechado.onchange = () => {
      document.getElementById("periodos-dia-editor").style.display = chkFechado.checked ? "none" : "";
    };
    ultimaAssinaturaEditor = assinaturaAtual;
  }

  diaEditorRenderizadoPara = diaSelecionadoProfessor;
}

// Etiqueta colorida com o idioma da aula (só quando o professor ensina mais de um idioma;
// aulas antigas, sem o campo, contam como inglês)
function badgeIdiomaAula(aula) {
  if (idiomasAtuaisProfessor.length < 2) return "";
  const idioma = IDIOMAS[idiomaValido(aula.idioma)];
  return `<span class="badge-idioma" style="background:${idioma.cor}">${idioma.nome}</span>`;
}

function aulasAtivasDoDia(dataIso) {
  return aulasCache
    .filter((a) => a.data === dataIso && noFiltroAgenda(a) && a.status !== "cancelada" && a.status !== "recusada")
    .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
}

// -------------------- COMPROMISSOS DA AGENDA --------------------
// Lembretes pessoais do professor num dia (médico, reunião...), com horário opcional.
// Ficam em anotacoesAgenda com tipo "compromisso" (privado: só o professor lê).

function compromissosDoDia(dataIso) {
  return Object.entries(anotacoesAgendaCache)
    .filter(([, n]) => n.tipo === "compromisso" && n.data === dataIso)
    .map(([id, n]) => ({ id, ...n }))
    .sort((a, b) => (a.horaInicio || "").localeCompare(b.horaInicio || ""));
}

function horarioDoCompromisso(c) {
  return c.horaInicio ? faixaHorario(c.horaInicio, c.horaFim) : "Dia todo";
}

function montarListaCompromissos(dataIso) {
  const lista = compromissosDoDia(dataIso);
  if (!lista.length) return "";
  return `<ul class="lista-compromissos">${lista.map((c) => `
    <li class="item-compromisso">
      <span class="hora-compromisso">${escapeHtml(horarioDoCompromisso(c))}</span>
      <span class="texto-compromisso">${escapeHtml(c.texto)}</span>
      <button type="button" class="btn-remover-compromisso" title="Apagar compromisso" aria-label="Apagar compromisso" onclick="removerCompromisso('${c.id}')">${icone("x")}</button>
    </li>`).join("")}</ul>`;
}

async function adicionarCompromisso() {
  const dataIso = diaSelecionadoProfessor;
  const campoTexto = document.getElementById("compromisso-texto");
  const inicio = document.getElementById("compromisso-inicio").value;
  const fim = document.getElementById("compromisso-fim").value;
  const status = document.getElementById("status-compromisso");
  const texto = campoTexto.value.trim();
  if (!dataIso || !texto) { status.textContent = "Escreva o compromisso."; return; }
  if (fim && !inicio) { status.textContent = "Coloque também o horário de início."; return; }
  if (inicio && fim && fim <= inicio) { status.textContent = "O fim tem que ser depois do início."; return; }
  // Limpa o formulário na hora (o compromisso já aparece na lista); se falhar, devolve o texto
  const campos = ["compromisso-texto", "compromisso-inicio", "compromisso-fim"].map((id) => document.getElementById(id));
  const digitado = campos.map((c) => c.value);
  campos.forEach((c) => { c.value = ""; });
  status.textContent = "";
  try {
    await db.collection("usuarios").doc(professorIdAtual).collection("anotacoesAgenda").add({
      tipo: "compromisso",
      data: dataIso,
      texto,
      horaInicio: inicio || "",
      horaFim: inicio ? fim || "" : "",
      atualizadoEm: firebase.firestore.FieldValue.serverTimestamp()
    });
  } catch (e) {
    console.error(e);
    campos.forEach((c, i) => { if (c.isConnected && !c.value) c.value = digitado[i]; });
    status.textContent = "Não foi possível salvar o compromisso agora. Tente de novo.";
  }
}

async function removerCompromisso(id) {
  const c = anotacoesAgendaCache[id];
  if (!c || !(await confirmar(`Apagar o compromisso "${c.texto}"?`, { botao: "Apagar", perigo: true }))) return;
  try {
    await db.collection("usuarios").doc(professorIdAtual).collection("anotacoesAgenda").doc(id).delete();
  } catch (e) {
    console.error(e);
    avisar("Não foi possível apagar agora. Tente de novo.");
  }
}

// Compromissos de hoje e amanhã, no topo da Agenda
function montarCompromissosProximos(hojeIso, amanhaIso) {
  const agora = new Date();
  const horaAgora = `${String(agora.getHours()).padStart(2, "0")}:${String(agora.getMinutes()).padStart(2, "0")}`;
  const proximos = [hojeIso, amanhaIso].flatMap((d) => compromissosDoDia(d).filter((c) =>
    d !== hojeIso || !c.horaInicio || (c.horaFim || c.horaInicio) >= horaAgora));
  if (!proximos.length) return "";
  return `
    <div class="cartao-compromissos-proximos" id="compromissos-proximos">
      <h3>${icone("bell")} Seus compromissos</h3>
      <ul class="lista-compromissos">${proximos.map((c) => `
        <li class="item-compromisso">
          <span class="hora-compromisso">${escapeHtml(rotuloDiaPainel(c.data, hojeIso, amanhaIso))} · ${escapeHtml(horarioDoCompromisso(c))}</span>
          <span class="texto-compromisso">${escapeHtml(c.texto)}</span>
        </li>`).join("")}</ul>
    </div>`;
}

// Muda quando as aulas do dia mudam ou quando uma anotação salva daquele dia muda
function assinaturaAnotacoesDia(dataIso) {
  const ids = [dataIso, ...aulasAtivasDoDia(dataIso).map((a) => a.id)];
  return JSON.stringify(ids.map((id) => [id, (anotacoesAgendaCache[id] || {}).texto || ""]));
}

// Campos de anotação do dia: uma anotação geral do dia + uma por aula marcada
function montarAnotacoesDia(dataIso) {
  const campo = (id, rotulo) => {
    const salvo = (anotacoesAgendaCache[id] || {}).texto || "";
    const texto = rascunhosAnotacoes[id] !== undefined ? rascunhosAnotacoes[id] : salvo;
    return `
      <div class="campo-anotacao-agenda">
        <label for="nota-${escapeHtml(id)}">${rotulo}</label>
        <textarea id="nota-${escapeHtml(id)}" data-nota-id="${escapeHtml(id)}" placeholder="Registre o que foi trabalhado, combinados, lembretes...">${escapeHtml(texto)}</textarea>
      </div>
    `;
  };

  const porAula = aulasAtivasDoDia(dataIso).map((a) =>
    campo(a.id, `Aula ${escapeHtml(faixaHorario(a.horaInicio, a.horaFim))} — ${escapeHtml(a.alunoNome)}`)
  ).join("");

  return `
    <div class="anotacoes-dia-professor" oninput="registrarRascunhoAnotacao(event)">
      <h4 style="font-size:0.85rem; margin:0 0 0.6rem;">Anotações (só você vê)</h4>
      ${campo(dataIso, "Anotações do dia")}
      ${porAula}
      <button type="button" class="btn btn-primario" style="padding:0.4em 0.9em; font-size:0.85rem;" onclick="salvarAnotacoesDia()">Salvar anotações</button>
    </div>
  `;
}

function registrarRascunhoAnotacao(evento) {
  const alvo = evento.target;
  if (alvo && alvo.dataset && alvo.dataset.notaId) {
    rascunhosAnotacoes[alvo.dataset.notaId] = alvo.value;
  }
}

async function salvarAnotacoesDia() {
  const dataIso = diaSelecionadoProfessor;
  if (!dataIso) return;
  const colecao = db.collection("usuarios").doc(professorIdAtual).collection("anotacoesAgenda");
  const lote = db.batch();
  const idsAulas = new Set(aulasAtivasDoDia(dataIso).map((a) => a.id));
  let alteradas = 0;

  document.querySelectorAll("#anotacoes-dia-wrap textarea[data-nota-id]").forEach((campo) => {
    const id = campo.dataset.notaId;
    const texto = campo.value.trim();
    const salvo = (anotacoesAgendaCache[id] || {}).texto || "";
    if (texto === salvo) { delete rascunhosAnotacoes[id]; return; }
    alteradas++;
    if (!texto) {
      lote.delete(colecao.doc(id));
    } else {
      lote.set(colecao.doc(id), {
        tipo: idsAulas.has(id) ? "aula" : "dia",
        data: dataIso,
        texto,
        atualizadoEm: firebase.firestore.FieldValue.serverTimestamp()
      });
    }
  });

  if (alteradas === 0) return;
  try {
    await lote.commit();
    // limpa os rascunhos só depois de salvar; o listener em tempo real reconstrói os campos
    document.querySelectorAll("#anotacoes-dia-wrap textarea[data-nota-id]").forEach((campo) => {
      delete rascunhosAnotacoes[campo.dataset.notaId];
    });
  } catch (e) {
    alert("Não foi possível salvar as anotações. Tente novamente em instantes.");
    console.error(e);
  }
}

function montarListaAulasDia(dataIso) {
  const aulasDoDia = aulasCache
    .filter((a) => a.data === dataIso && noFiltroAgenda(a) && a.status !== "cancelada" && a.status !== "recusada")
    .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));

  if (aulasDoDia.length === 0) return `<p class="vazio">Nenhuma aula marcada nesse dia.</p>`;

  return aulasDoDia.map((a) => `
    <div class="cartao-aula">
      <div class="aula-info">
        <strong>${escapeHtml(a.alunoNome)}</strong>
        <span>${escapeHtml(faixaHorario(a.horaInicio, a.horaFim))}</span>
        <span class="badge-modalidade badge-${a.modalidade}">${legendaModalidade(a.modalidade)}</span>
        ${a.reposicao ? '<span class="badge-status badge-reposicao">Reposição</span>' : ""}
        ${a.horarioSugerido && a.status === "pendente" ? '<span class="badge-status badge-horario-sugerido">Horário sugerido</span>' : ""}
        ${badgeIdiomaAula(a)}
        <span class="badge-status badge-status-${statusExibido(a)}">${legendaStatusAula(statusExibido(a))}</span>
      </div>
      ${acoesAulaHtml(a)}
    </div>
  `).join("");
}

// Monta o formulário que deixa o professor ajustar (ou fechar) a
// disponibilidade só do dia selecionado, sem afetar a grade semanal
// recorrente. Começa preenchido com a exceção já salva, se houver, ou
// com o horário padrão daquele dia da semana como sugestão.
function montarEditorDisponibilidadeDia() {
  const dataIso = diaSelecionadoProfessor;
  const override = overridesAgendaCache[dataIso];
  const diaSemana = chaveDiaSemana(dataIso);
  const blocosBase = override ? (override.blocos || []) : ((configAgendaAtual.disponibilidade || {})[diaSemana] || []);
  const fechado = !!(override && override.fechado);

  const periodosHtml = PERIODOS_DIA.map((periodo) => {
    const bloco = blocosBase.find((b) => periodoDoHorario(b.inicio) === periodo.chave);
    const ativo = !!bloco;
    const inicio = bloco ? bloco.inicio : periodo.padraoInicio;
    const fim = bloco ? bloco.fim : periodo.padraoFim;
    return `
      <div class="linha-periodo-config">
        <label class="chk-periodo-label">
          <input type="checkbox" class="chk-periodo-dia-ativo" data-periodo="${periodo.chave}" ${ativo ? "checked" : ""} onchange="alternarPeriodoConfig(this)">
          ${periodo.nome}
        </label>
        <input type="time" class="input-inicio-periodo-dia" data-periodo="${periodo.chave}" value="${inicio}" ${ativo ? "" : "disabled"}>
        <span>até</span>
        <input type="time" class="input-fim-periodo-dia" data-periodo="${periodo.chave}" value="${fim}" ${ativo ? "" : "disabled"}>
      </div>
    `;
  }).join("");

  // Sem exceção salva, sugere as modalidades da configuração geral
  const modalidadesBase = modalidadesDaData(configAgendaAtual, overridesAgendaCache, dataIso);
  const modalidadesHtml = `
    <div class="modalidades-dia-editor">
      <span class="rotulo-modalidades-dia">Atendimento nesse dia:</span>
      <label><input type="checkbox" class="chk-modalidade-dia" value="online" ${modalidadesBase.includes("online") ? "checked" : ""}> Online</label>
      <label><input type="checkbox" class="chk-modalidade-dia" value="presencial" ${modalidadesBase.includes("presencial") ? "checked" : ""}> Presencial</label>
    </div>
  `;

  return `
    <div class="editor-dia-professor">
      <h4 style="font-size:0.85rem; margin:0 0 0.6rem;">Ajustar disponibilidade só desse dia</h4>
      <label class="chk-periodo-label" style="margin-bottom:0.7rem;">
        <input type="checkbox" id="chk-dia-fechado" ${fechado ? "checked" : ""}>
        Fechado nesse dia (sem atendimento)
      </label>
      <div id="periodos-dia-editor" class="periodos-dia" ${fechado ? 'style="display:none;"' : ""}>${periodosHtml}${modalidadesHtml}</div>
      <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-top:0.8rem;">
        <button type="button" class="btn btn-primario" style="padding:0.4em 0.9em; font-size:0.85rem;" onclick="salvarOverrideDia()">Salvar horário desse dia</button>
        ${override ? `<button type="button" class="btn btn-secundario" style="padding:0.4em 0.9em; font-size:0.85rem;" onclick="restaurarOverrideDia()">Restaurar horário padrão</button>` : ""}
      </div>
    </div>
  `;
}

async function salvarOverrideDia() {
  const dataIso = diaSelecionadoProfessor;
  const fechado = document.getElementById("chk-dia-fechado").checked;
  const blocos = [];
  let modalidades = [];

  if (!fechado) {
    modalidades = Array.from(document.querySelectorAll(".chk-modalidade-dia:checked")).map((c) => c.value);
    if (modalidades.length === 0) {
      alert("Marque pelo menos uma modalidade (online ou presencial) pra esse dia.");
      return;
    }
    PERIODOS_DIA.forEach((periodo) => {
      const chk = document.querySelector(`.chk-periodo-dia-ativo[data-periodo="${periodo.chave}"]`);
      if (chk && chk.checked) {
        const inicio = document.querySelector(`.input-inicio-periodo-dia[data-periodo="${periodo.chave}"]`).value;
        const fim = document.querySelector(`.input-fim-periodo-dia[data-periodo="${periodo.chave}"]`).value;
        if (inicio && fim && inicio < fim) blocos.push({ inicio, fim });
      }
    });
    if (blocos.length === 0) {
      alert('Marque pelo menos um período com horário válido, ou marque "Fechado nesse dia".');
      return;
    }
  }

  try {
    await db.collection("usuarios").doc(professorIdAtual)
      .collection("agendaOverrides").doc(dataIso).set({ fechado, blocos, modalidades });
  } catch (e) {
    alert("Não foi possível salvar o ajuste desse dia. Tente novamente em instantes.");
    console.error(e);
  }
}

async function restaurarOverrideDia() {
  if (!(await confirmar("Restaurar o horário padrão desse dia? Isso remove o ajuste feito só pra ele.", { botao: "Restaurar" }))) return;
  try {
    await db.collection("usuarios").doc(professorIdAtual)
      .collection("agendaOverrides").doc(diaSelecionadoProfessor).delete();
  } catch (e) {
    alert("Não foi possível restaurar o horário padrão. Tente novamente em instantes.");
    console.error(e);
  }
}

function mensagemCancelamentoPeloProfessor(aula, nomeAluno) {
  return preencherMensagemWhatsapp(modeloMensagemWhatsapp(configAgendaAtual, "cancelamentoProfessor"), dadosDaMensagemWhatsapp({
    aluno: nomeAluno, data: aula.data, hora: aula.horaInicio, modalidade: aula.modalidade,
    idioma: aula.idioma, mostrarIdioma: idiomasAtuaisProfessor.length > 1, reposicao: aula.reposicao
  }));
}

// Confirma na janela do app. Se o aluno tem telefone (no perfil, ou no cadastro do
// aluno sem app), o clique em "Cancelar aula" já abre o WhatsApp com o aviso pronto.
function cancelarAulaComoProfessor(aulaId) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  if (!aula) return;
  const telefone = telefoneDoAluno(aula.alunoId);
  confirmarComWhatsapp({
    titulo: "Cancelar aula",
    texto: `Cancelar a aula de ${aula.alunoNome} (${descricaoAula(aula)})? O horário volta a ficar livre.\n\nPara o aluno repor essa aula, dê 1 crédito de reposição para ele em "Meus Alunos".`,
    botao: "Cancelar aula",
    link: telefone ? linkWhatsapp(telefone, mensagemCancelamentoPeloProfessor(aula, aula.alunoNome)) : null,
    feito: "Aula cancelada. Mande a mensagem no WhatsApp para o aluno saber.",
    semLink: "O aluno não tem WhatsApp cadastrado: avise de outro jeito.",
    acao: () => db.collection("aulas").doc(aulaId).update({ status: "cancelada", canceladoPor: "professor" })
  });
}

// -------------------- EDITAR AULA --------------------
// Ajusta o horário e a modalidade de uma aula (ex: marcada das 10 às 11, mas foi das
// 10 às 12). Mudar só o término (ou a modalidade) atualiza a própria aula. Mudar o
// início remarca: o id da aula é "professor_data_hora", então nasce uma aula no
// horário novo (com a mesma situação) e a antiga fica cancelada, marcada como
// remarcada — sem ocupar o horário e sem contar como cancelada.

function abrirEditarAula(aulaId) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  if (!aula) return;
  let modal = document.getElementById("modal-editar-aula");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "modal-editar-aula";
    modal.className = "modal-oculto";
    document.body.appendChild(modal);
  }
  modal.innerHTML = `
    <div class="modal-conteudo">
      <div class="modal-cabecalho">
        <h3>Editar aula</h3>
        <button type="button" class="btn-fechar-modal" title="Fechar" onclick="fecharEditarAula()">${icone("x")}</button>
      </div>
      <p class="data-msg">${escapeHtml(aula.alunoNome)} · ${formatarDataBR(aula.data)}${aula.reposicao ? " · Reposição" : ""}</p>
      <div class="linha-marcar-aula">
        <div class="campo-perfil"><label for="editar-inicio">Início</label><input type="time" id="editar-inicio" value="${escapeHtml(aula.horaInicio)}"></div>
        <div class="campo-perfil"><label for="editar-fim">Término</label><input type="time" id="editar-fim" value="${escapeHtml(aula.horaFim || somarMinutos(aula.horaInicio, duracaoDaAula(aula)))}"></div>
      </div>
      <div class="campo-perfil">
        <label for="editar-modalidade">Modalidade</label>
        <select id="editar-modalidade">${["online", "presencial"].map((m) => `<option value="${m}" ${m === aula.modalidade ? "selected" : ""}>${legendaModalidade(m)}</option>`).join("")}</select>
      </div>
      <p class="dica-plano" id="duracao-editar-aula"></p>
      <button class="btn btn-primario" id="btn-salvar-edicao-aula" onclick="salvarEdicaoAula('${aula.id}')">Salvar horário</button>
      <p class="status-msg" id="status-editar-aula"></p>
      ${montarSituacaoNaEdicao(aula)}
    </div>`;
  const mostrarDuracao = () => {
    const ini = document.getElementById("editar-inicio").value, fim = document.getElementById("editar-fim").value;
    const min = ini && fim ? minutosDoHorario(fim) - minutosDoHorario(ini) : 0;
    document.getElementById("duracao-editar-aula").textContent = min > 0
      ? `Duração: ${formatarMinutos(min)}${aula.reposicao ? " (é a duração descontada da reposição)" : ""}` : "";
  };
  modal.querySelectorAll("input").forEach((c) => c.addEventListener("input", mostrarDuracao));
  mostrarDuracao();
  modal.classList.remove("modal-oculto");
}

// Situação da aula na janela "Editar": dizer se ela aconteceu ou não, ou cancelar —
// inclusive numa aula que já tinha sido dada como concluída (ex: a aluna faltou)
function montarSituacaoNaEdicao(aula) {
  const jaComecou = inicioDaAula(aula) <= new Date();
  const botoes = [];
  if (aula.status !== "concluida" && jaComecou) {
    botoes.push(`<button type="button" class="btn btn-secundario btn-mini" onclick="situacaoPelaEdicao('${aula.id}', 'realizada')">Foi realizada</button>`);
  }
  if (aula.status !== "nao-realizada" && jaComecou) {
    botoes.push(`<button type="button" class="btn btn-secundario btn-mini" onclick="situacaoPelaEdicao('${aula.id}', 'nao-realizada')">Não foi realizada</button>`);
  }
  botoes.push(`<button type="button" class="excluir" onclick="situacaoPelaEdicao('${aula.id}', 'cancelar')">Cancelar aula</button>`);
  return `
    <div class="situacao-editar-aula">
      <span class="rotulo-situacao">Situação: <strong>${legendaStatusAula(statusExibido(aula))}</strong></span>
      <div class="aula-acoes">${botoes.join("")}</div>
    </div>`;
}

async function situacaoPelaEdicao(aulaId, acao) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  if (!aula) return;
  fecharEditarAula();
  if (acao === "cancelar") {
    cancelarAulaComoProfessor(aulaId);
    return;
  }
  if (acao === "realizada") {
    // Não realizada -> realizada: tira antes a reposição que ela tinha gerado
    if (aula.status === "nao-realizada") await desfazerAulaNaoRealizada(aulaId);
    await concluirAula(aulaId);
    return;
  }
  // Não foi realizada (também a partir de "concluída"): a reposição vale no idioma da aula
  const ganho = aula.reposicao ? "Os minutos de reposição que ela usou voltam para o aluno." : `O aluno ganha ${formatarMinutos(duracaoDaAula(aula))} de reposição para marcar outra aula.`;
  if (!(await confirmar(`A aula de ${aula.alunoNome} (${descricaoAula(aula)}) não foi realizada?\n\n${ganho}`, { botao: "Não foi realizada" }))) return;
  registrarAulaNaoRealizada(aula, idiomaValido(aula.idioma));
}

function fecharEditarAula() {
  const modal = document.getElementById("modal-editar-aula");
  if (modal) modal.classList.add("modal-oculto");
}

async function salvarEdicaoAula(aulaId) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  const status = document.getElementById("status-editar-aula");
  if (!aula) return;
  const inicio = document.getElementById("editar-inicio").value;
  const fim = document.getElementById("editar-fim").value;
  const modalidade = document.getElementById("editar-modalidade").value;
  const duracao = inicio && fim ? minutosDoHorario(fim) - minutosDoHorario(inicio) : 0;
  if (!inicio || !fim || duracao < 10 || duracao > 300) {
    status.textContent = "Confira os horários: o término precisa ser depois do início (aula de 10 min a 5 horas).";
    return;
  }
  // Não pode encavalar com outra aula do dia (a própria não conta)
  const choque = aulasQueOcupam(aula.data, inicio).find((a) => a.id !== aula.id &&
    minutosDoHorario(a.horaInicio) < minutosDoHorario(fim) && minutosDoHorario(a.horaFim || somarMinutos(a.horaInicio, 60)) > minutosDoHorario(inicio));
  if (choque) {
    status.textContent = `Esse horário bate com a aula de ${choque.alunoNome} às ${choque.horaInicio}.`;
    return;
  }
  const nada = inicio === aula.horaInicio && fim === aula.horaFim && modalidade === aula.modalidade;
  if (nada) { fecharEditarAula(); return; }

  document.getElementById("btn-salvar-edicao-aula").disabled = true;
  status.textContent = "Salvando...";
  try {
    if (inicio === aula.horaInicio) {
      await db.collection("aulas").doc(aula.id).update({ horaFim: fim, modalidade });
    } else {
      await remarcarAula(aula, inicio, fim, modalidade);
    }
  } catch (e) {
    console.error(e);
    document.getElementById("btn-salvar-edicao-aula").disabled = false;
    status.textContent = e.message && /reservado/.test(e.message) ? e.message : mensagemErroGravacao(e, "Não foi possível salvar a aula.").replace(/\n+/g, " ");
    return;
  }
  if (alunosCache.some((a) => a.id === aula.alunoId)) {
    db.collection("usuarios").doc(aula.alunoId).collection("notificacoes")
      .add(notificacaoParaAluno("aula-marcada", `Seu professor ajustou a aula de ${formatarDataBR(aula.data)}: agora é ${faixaHorario(inicio, fim)}, ${legendaModalidade(modalidade).toLowerCase()}.`, aula.idioma))
      .catch((e) => console.warn("Não foi possível avisar o aluno do ajuste:", e));
  }
  fecharEditarAula();
}

// Novo início: cria a aula no horário novo (como "agendada", o que as regras pedem
// para uma aula marcada pelo professor) e devolve a situação dela; a antiga fica
// cancelada com "remarcadaPara"
async function remarcarAula(aula, inicio, fim, modalidade) {
  const novoId = await agendarAula(professorIdAtual, aula.data, inicio, fim, modalidade, aula.alunoId, aula.alunoNome,
    !!aula.reposicao, aula.idioma, "agendada");
  const extras = {};
  if (aula.status !== "agendada") extras.status = aula.status;
  if (aula.concluirAoTerminar) extras.concluirAoTerminar = true;
  if (Object.keys(extras).length) await db.collection("aulas").doc(novoId).update(extras);
  await db.collection("aulas").doc(aula.id).update({ status: "cancelada", canceladoPor: "professor", remarcadaPara: novoId });
  // As anotações da aula vão junto
  const nota = anotacoesAgendaCache[aula.id];
  if (nota && nota.texto) {
    const col = db.collection("usuarios").doc(professorIdAtual).collection("anotacoesAgenda");
    await col.doc(novoId).set({ ...nota, atualizadoEm: firebase.firestore.FieldValue.serverTimestamp() });
    await col.doc(aula.id).delete();
  }
}

async function concluirAula(aulaId) {
  const aula = aulasCache.find((a) => a.id === aulaId);
  const agora = new Date();
  const aindaNaoComecou = aula && (aula.data > dataDeHojeISO() ||
    (aula.data === dataDeHojeISO() && minutosDoHorario(aula.horaInicio) > agora.getHours() * 60 + agora.getMinutes()));
  if (aindaNaoComecou && !(await confirmar("Essa aula ainda não aconteceu. Marcar como concluída mesmo assim?", { botao: "Marcar como concluída" }))) return;
  try {
    await db.collection("aulas").doc(aulaId).update({ status: "concluida" });
  } catch (e) {
    console.error(e);
    alert("Não foi possível concluir a aula agora. Tente novamente.");
  }
}

// -------------------- ABA: AULAS MARCADAS (por aluno) --------------------

function montarAbaAulas(alunoId) {
  const aulasDoAluno = aulasCache
    .filter((a) => a.alunoId === alunoId && noFiltroAgenda(a) && !a.remarcadaPara)
    .sort((a, b) => (b.data + b.horaInicio).localeCompare(a.data + a.horaInicio)); // mais recente primeiro

  if (aulasDoAluno.length === 0) {
    return `<p class="vazio">Nenhuma aula marcada com este aluno ainda.</p>`;
  }

  return aulasDoAluno.map((a) => `
    <div class="cartao-aula">
      <div class="aula-info">
        <span>${formatarDataBR(a.data)} · ${escapeHtml(faixaHorario(a.horaInicio, a.horaFim))}</span>
        <span class="badge-modalidade badge-${a.modalidade}">${legendaModalidade(a.modalidade)}</span>
        ${a.reposicao ? '<span class="badge-status badge-reposicao">Reposição</span>' : ""}
        ${badgeIdiomaAula(a)}
        <span class="badge-status badge-status-${statusExibido(a)}">${legendaStatusAula(statusExibido(a))}</span>
      </div>
      ${acoesAulaHtml(a)}
    </div>
  `).join("");
}

// -------------------- ALUNOS SEM APP --------------------
// Para quem não consegue usar o app: o professor cadastra o aluno (nome e
// WhatsApp) e marca as aulas por ele. Enquanto o aluno estiver sem aula marcada
// (ou com reposição para usar), a agenda mostra um lembrete — todo dia, até a
// aula ser marcada.

function escutarAlunosSemApp(uid) {
  db.collection("usuarios").doc(uid).collection("alunosSemApp").orderBy("nome")
    .onSnapshot((snap) => {
      alunosSemAppCache = ordenarPorNome(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      renderizarAlunosSemApp();
      renderizarHojeProfessor();
    }, (erro) => console.warn("Não foi possível carregar os alunos sem app:", erro));
}

// Próxima aula marcada (ainda por acontecer) de um aluno — num idioma, se informado — ou null
function proximaAulaDoAluno(alunoId, idioma) {
  const agora = new Date();
  return aulasCache
    .filter((a) => a.alunoId === alunoId && a.status === "agendada" && fimDaAula(a) > agora &&
      (!idioma || aulaDoIdioma(a, idioma)))
    .sort((a, b) => (a.data + a.horaInicio).localeCompare(b.data + b.horaInicio))[0] || null;
}

function lembretesAlunosSemApp() {
  return alunosSemAppCache.map((aluno) => {
    const idioma = idiomaDoAlunoSemApp(aluno);
    const { saldo } = creditosDoAluno(aluno.id, idioma);
    const motivos = [];
    if (idiomasAtuaisProfessor.length > 1) motivos.push(IDIOMAS[idioma].nome);
    if (!proximaAulaDoAluno(aluno.id, idioma)) motivos.push("nenhuma aula marcada");
    // Só com um crédito inteiro (60 min) há uma aula extra para marcar
    const creditos = creditosDeReposicao(saldo);
    if (creditos > 0) motivos.push(`${creditos} ${creditos === 1 ? "crédito" : "créditos"} de reposição para marcar (${formatarMinutos(saldo)})`);
    return motivos.length ? { aluno, idioma, motivo: motivos.join(" · ") } : null;
  }).filter(Boolean);
}

function renderizarAlunosSemApp() {
  const lista = document.getElementById("lista-alunos-sem-app");
  if (!lista) return;
  const doIdioma = alunosSemAppCache.filter((a) => !idiomaAtivoProfessor || idiomaDoAlunoSemApp(a) === idiomaAtivoProfessor);
  if (doIdioma.length === 0) {
    lista.innerHTML = `<p class="vazio">Nenhum aluno sem app cadastrado${idiomaAtivoProfessor ? ` em ${IDIOMAS[idiomaAtivoProfessor].nome}` : ""}.</p>`;
    return;
  }
  lista.innerHTML = doIdioma.map((aluno) => {
    const idioma = idiomaDoAlunoSemApp(aluno);
    const proxima = proximaAulaDoAluno(aluno.id, idioma);
    const { saldo } = creditosDoAluno(aluno.id, idioma);
    const link = aluno.telefone ? linkWhatsapp(aluno.telefone, `Olá ${aluno.nome}! Tudo bem?`) : "";
    return `
      <div class="cartao-aluno-sem-app">
        <div class="aula-info">
          <strong>${escapeHtml(aluno.nome)}</strong>
          ${idiomasAtuaisProfessor.length > 1 ? `<span class="badge-idioma" style="background:${IDIOMAS[idioma].cor}">${IDIOMAS[idioma].nome}</span>` : ""}
          ${aluno.telefone ? `<span>${escapeHtml(aluno.telefone)}${link ? ` — <a href="${link}" target="_blank" rel="noopener">WhatsApp</a>` : ""}</span>` : ""}
          <span class="${proxima ? "" : "aviso-pedido"}">${proxima ? `Próxima aula: ${formatarDataBR(proxima.data)} · ${escapeHtml(faixaHorario(proxima.horaInicio, proxima.horaFim))}` : "Nenhuma aula marcada"}</span>
        </div>
        ${montarControleReposicao(aluno.id, idioma)}
        <div class="aula-acoes">
          <button class="btn btn-primario btn-mini" onclick="abrirMarcarAula('${aluno.id}')">Marcar aula</button>
          <button class="excluir" onclick="removerAlunoSemApp('${aluno.id}')">Remover</button>
        </div>
        ${montarRelatorioMensal(aluno.id)}
      </div>`;
  }).join("");
}

async function adicionarAlunoSemApp() {
  const nome = document.getElementById("input-nome-sem-app").value.trim().slice(0, 100);
  const telefone = document.getElementById("input-telefone-sem-app").value.trim().slice(0, 30);
  const idioma = idiomaValido(document.getElementById("input-idioma-sem-app").value || idiomasAtuaisProfessor[0]);
  if (!nome) { alert("Digite o nome do aluno."); return; }
  try {
    await db.collection("usuarios").doc(professorIdAtual).collection("alunosSemApp").add({
      nome, telefone, idioma, reposicoesConcedidas: 0, minutosReposicao: 0, criadoEm: firebase.firestore.FieldValue.serverTimestamp()
    });
    document.getElementById("input-nome-sem-app").value = "";
    document.getElementById("input-telefone-sem-app").value = "";
  } catch (e) {
    console.error(e);
    alert(mensagemErroGravacao(e, "Não foi possível cadastrar o aluno."));
  }
}

// Remove o cadastro e cancela as próximas aulas dele (o horário volta a ficar livre)
async function removerAlunoSemApp(alunoId) {
  const aluno = alunosSemAppCache.find((a) => a.id === alunoId);
  if (!aluno) return;
  if (!(await confirmar(`Remover ${aluno.nome}? As próximas aulas marcadas para ele(a) são canceladas.`, { botao: "Remover", perigo: true }))) return;
  const agora = new Date();
  const lote = db.batch();
  aulasCache
    .filter((a) => a.alunoId === alunoId && a.status === "agendada" && fimDaAula(a) > agora)
    .forEach((a) => lote.update(db.collection("aulas").doc(a.id), { status: "cancelada", canceladoPor: "professor" }));
  lote.delete(db.collection("usuarios").doc(professorIdAtual).collection("alunosSemApp").doc(alunoId));
  try {
    await lote.commit();
  } catch (e) {
    console.error(e);
    alert("Não foi possível remover o aluno. Tente novamente.");
  }
}

// -------------------- MARCAR AULA PELO PROFESSOR --------------------
// Para qualquer aluno: os do app e os sem app. O professor escolhe dia, horário e
// modalidade livremente (pode até ser fora da disponibilidade configurada); só não
// deixa encavalar com outra aula já marcada. Também serve para registrar, no fim do
// dia, uma aula que já aconteceu e não estava marcada: ela entra como concluída.

function abrirMarcarAula(alunoId, dataIso) {
  const seletor = document.getElementById("marcar-aluno");
  const opcao = (a) => `<option value="${a.id}" ${a.id === alunoId ? "selected" : ""}>${escapeHtml(a.nome)}</option>`;
  seletor.innerHTML = `<option value="">Escolha o aluno</option>` +
    (alunosCache.length ? `<optgroup label="Alunos do app">${alunosCache.map(opcao).join("")}</optgroup>` : "") +
    (alunosSemAppCache.length ? `<optgroup label="Alunos sem app">${alunosSemAppCache.map(opcao).join("")}</optgroup>` : "");

  const campoData = document.getElementById("marcar-data");
  campoData.value = dataIso || dataDeHojeISO();
  horarioEscolhidoMarcar = null;
  definirHorarioManual(false);
  document.getElementById("marcar-duracao").value = "";

  const modalidades = (configAgendaAtual && configAgendaAtual.modalidades && configAgendaAtual.modalidades.length)
    ? configAgendaAtual.modalidades : ["online", "presencial"];
  document.getElementById("marcar-modalidade").innerHTML = ["online", "presencial"]
    .map((m) => `<option value="${m}" ${m === modalidades[0] ? "selected" : ""}>${legendaModalidade(m)}</option>`).join("");

  const campoIdioma = document.getElementById("marcar-idioma");
  campoIdioma.innerHTML = idiomasAtuaisProfessor.map((id) => `<option value="${id}">${IDIOMAS[id].nome}</option>`).join("");
  document.getElementById("marcar-idioma-wrap").hidden = idiomasAtuaisProfessor.length < 2;
  if (idiomaAtivoProfessor) campoIdioma.value = idiomaAtivoProfessor; // a Agenda está num idioma: a aula começa nele
  escolherIdiomaDoAlunoNoFormulario();

  document.getElementById("status-marcar-aula").textContent = "";
  atualizarReposicaoMarcarAula();
  atualizarWhatsappMarcarAula();
  // Abre numa janela; a Agenda fica atrás (pode ter sido aberta em "Meus Alunos")
  mostrarAbaProfessor("agenda");
  const painel = document.getElementById("modal-marcar-aula");
  painel.classList.remove("modal-oculto");
  // Só depois de visível e com o idioma escolhido: com o formulário escondido, os
  // horários não eram desenhados e o dia aberto ficava sem nenhum horário
  renderizarHorariosMarcarAula();
}

// Horários livres do dia, iguais aos que o aluno vê ao agendar: a disponibilidade do
// professor (com a exceção do dia, se houver), em aulas da duração configurada, sem
// os horários já ocupados. "Outro horário" deixa marcar fora disso. Diferente do
// aluno, o professor também vê os horários que já passaram, para registrar uma aula
// que aconteceu sem estar marcada.
let horarioEscolhidoMarcar = null;
let horarioManualMarcar = false;

function formularioMarcarAulaAberto() {
  const painel = document.getElementById("modal-marcar-aula");
  return painel && !painel.classList.contains("modal-oculto");
}

// Idioma escolhido no formulário "Marcar aula" (cada idioma pode ter a própria configuração)
function idiomaDoFormularioMarcar() {
  const campo = document.getElementById("marcar-idioma");
  return idiomaValido((campo && campo.value) || idiomaAtivoProfessor || idiomasAtuaisProfessor[0]);
}

function duracaoDasAulas(idioma) {
  const config = configDoIdioma(configAgendaAtual, idioma || idiomaDoFormularioMarcar());
  return (config && config.duracaoAulaMinutos) || DURACAO_PADRAO_MINUTOS;
}

function horariosLivresDoDia(dataIso, idioma) {
  const config = configDoIdioma(configAgendaAtual, idioma || idiomaDoFormularioMarcar()) || {};
  const override = overridesAgendaCache[dataIso];
  const blocos = override
    ? (override.fechado ? [] : override.blocos || [])
    : (config.disponibilidade || {})[chaveDiaSemana(dataIso)] || [];
  const duracao = config.duracaoAulaMinutos || DURACAO_PADRAO_MINUTOS;
  const doDia = aulasCache.filter((a) => a.data === dataIso && !a.remarcadaPara && STATUS_QUE_OCUPAM.includes(a.status));
  return gerarSlotsLivres(blocos, duracao, config.intervaloMinutos, doDia)
    .filter((h) => slotsSemConflito([h], duracao, aulasQueOcupam(dataIso, h)).length > 0);
}

function horarioJaPassou(dataIso, hora) {
  return new Date(`${dataIso}T${hora}:00`) < new Date();
}

const STATUS_QUE_OCUPAM = ["agendada", "pendente", "concluida"];

// Aulas do dia que impedem marcar outra num horário, em qualquer idioma (o professor
// não dá duas aulas ao mesmo tempo). Num horário que ainda vai acontecer, uma aula
// cancelada ou recusada libera o horário. Num horário que já passou, o professor só
// registra aula onde não houve agendamento nenhum: qualquer aula ali (cancelada, não
// realizada...) já ocupa o horário.
function aulasQueOcupam(dataIso, hora) {
  const passou = horarioJaPassou(dataIso, hora);
  return aulasCache.filter((a) => a.data === dataIso && !a.remarcadaPara && (passou || STATUS_QUE_OCUPAM.includes(a.status)));
}

function renderizarHorariosMarcarAula() {
  const container = document.getElementById("marcar-slots");
  if (!container || !formularioMarcarAulaAberto()) return;
  const data = document.getElementById("marcar-data").value;
  if (!data) {
    container.innerHTML = `<p class="vazio">Escolha o dia para ver os horários.</p>`;
    return;
  }
  const horarios = horariosLivresDoDia(data);
  if (horarioEscolhidoMarcar && !horarios.includes(horarioEscolhidoMarcar)) horarioEscolhidoMarcar = null;
  if (horarios.length === 0) {
    container.innerHTML = `<p class="vazio">Nenhum horário livre na sua disponibilidade nesse dia.</p>`;
    return;
  }
  const duracao = duracaoDasAulas();
  document.getElementById("marcar-duracao").placeholder = `${duracao} (padrão)`;
  const algumPassou = horarios.some((h) => horarioJaPassou(data, h));
  container.innerHTML = `<div class="slots-grade">${horarios.map((h) => `
    <button type="button" class="btn-slot-horario${h === horarioEscolhidoMarcar && !horarioManualMarcar ? " escolhido" : ""}${horarioJaPassou(data, h) ? " slot-passado" : ""}"
      ${horarioJaPassou(data, h) ? `title="${horarioJaPassou(data, somarMinutos(h, duracao)) ? "Já terminou: a aula fica registrada como concluída" : "Está acontecendo agora: a aula fica em andamento e é concluída no fim do horário"}"` : ""}
      aria-pressed="${h === horarioEscolhidoMarcar && !horarioManualMarcar}" onclick="escolherHorarioMarcarAula('${h}')">${faixaHorario(h, somarMinutos(h, duracao))}</button>`).join("")}
  </div>
  ${algumPassou ? `<p class="dica-plano">Horários que já começaram (mais claros) servem para registrar uma aula: se já terminou, entra como concluída; se está acontecendo agora, fica em andamento e é concluída sozinha no fim do horário.</p>` : ""}`;
}

function selecionarDiaMarcarAula() {
  horarioEscolhidoMarcar = null;
  document.getElementById("status-marcar-aula").textContent = "";
  renderizarHorariosMarcarAula();
}

function escolherHorarioMarcarAula(hora) {
  horarioEscolhidoMarcar = hora;
  definirHorarioManual(false);
  renderizarHorariosMarcarAula();
}

function definirHorarioManual(ligado) {
  horarioManualMarcar = ligado;
  const campo = document.getElementById("marcar-hora");
  campo.hidden = !ligado;
  if (!ligado) campo.value = "";
  document.getElementById("btn-outro-horario").textContent = ligado
    ? "Voltar para os horários da minha disponibilidade" : "Não achou o horário? Marque um horário diferente";
  document.getElementById("dica-horario-manual").hidden = !ligado;
}

function alternarHorarioManual() {
  definirHorarioManual(!horarioManualMarcar);
  if (horarioManualMarcar) document.getElementById("marcar-hora").focus();
  renderizarHorariosMarcarAula();
}

function fecharMarcarAula() {
  document.getElementById("modal-marcar-aula").classList.add("modal-oculto");
}

// Aluno sem app estuda um idioma só: escolher ele já escolhe o idioma da aula
function escolherIdiomaDoAlunoNoFormulario() {
  const semApp = alunosSemAppCache.find((a) => a.id === document.getElementById("marcar-aluno").value);
  if (semApp) document.getElementById("marcar-idioma").value = idiomaDoAlunoSemApp(semApp);
}

function trocarAlunoMarcarAula() {
  escolherIdiomaDoAlunoNoFormulario();
  atualizarReposicaoMarcarAula();
  atualizarWhatsappMarcarAula();
  renderizarHorariosMarcarAula(); // o idioma pode ter mudado, e com ele os horários
}

// Telefone do aluno escolhido no formulário: o do perfil (aluno do app) ou o do cadastro (sem app)
function telefoneDoAluno(alunoId) {
  const aluno = alunosCache.find((a) => a.id === alunoId) || alunosSemAppCache.find((a) => a.id === alunoId);
  return (aluno && aluno.telefone) || "";
}

// "Enviar a confirmação pelo WhatsApp" só aparece se o aluno tem telefone
function atualizarWhatsappMarcarAula() {
  const temTelefone = !!telefoneDoAluno(document.getElementById("marcar-aluno").value);
  document.getElementById("marcar-whatsapp-wrap").hidden = !temTelefone;
  document.getElementById("marcar-whatsapp").checked = temTelefone;
}

function mensagemConfirmacaoPeloProfessor(nomeAluno, dataIso, hora, modalidade, idioma, reposicao) {
  return preencherMensagemWhatsapp(modeloMensagemWhatsapp(configAgendaAtual, "confirmacaoProfessor"), dadosDaMensagemWhatsapp({
    aluno: nomeAluno, data: dataIso, hora, modalidade, idioma, mostrarIdioma: idiomasAtuaisProfessor.length > 1, reposicao
  }));
}

// A opção "reposição" só aparece se o aluno escolhido tem crédito no idioma da aula
function atualizarReposicaoMarcarAula() {
  const alunoId = document.getElementById("marcar-aluno").value;
  const idioma = idiomaValido(document.getElementById("marcar-idioma").value);
  const { saldo } = alunoId ? creditosDoAluno(alunoId, idioma) : { saldo: 0 };
  const wrap = document.getElementById("marcar-reposicao-wrap");
  const chk = document.getElementById("marcar-reposicao");
  wrap.hidden = saldo === 0;
  chk.checked = creditosDeReposicao(saldo) >= 1 && alunosSemAppCache.some((a) => a.id === alunoId) && !proximaAulaDoAluno(alunoId, idioma);
  document.getElementById("marcar-reposicao-saldo").textContent =
    `${formatarCreditos(saldo)}${idiomasAtuaisProfessor.length > 1 ? ` em ${IDIOMAS[idioma].nome}` : ""}`;
}

async function confirmarMarcarAula() {
  const status = document.getElementById("status-marcar-aula");
  const alunoId = document.getElementById("marcar-aluno").value;
  const data = document.getElementById("marcar-data").value;
  const hora = horarioManualMarcar ? document.getElementById("marcar-hora").value : horarioEscolhidoMarcar;
  const modalidade = document.getElementById("marcar-modalidade").value;
  const idioma = document.getElementById("marcar-idioma").value;
  const reposicao = !document.getElementById("marcar-reposicao-wrap").hidden && document.getElementById("marcar-reposicao").checked;
  const aluno = alunosCache.find((a) => a.id === alunoId) || alunosSemAppCache.find((a) => a.id === alunoId);

  if (!aluno) { status.textContent = "Escolha o aluno."; return; }
  if (!data || !hora) { status.textContent = "Escolha o dia e o horário."; return; }
  // Duração: a digitada no formulário (ex: uma reposição de 1h20) ou a configurada
  const duracaoDigitada = parseInt(document.getElementById("marcar-duracao").value, 10);
  if (document.getElementById("marcar-duracao").value.trim() && !(duracaoDigitada >= 10 && duracaoDigitada <= 300)) {
    status.textContent = "Duração inválida: use de 10 a 300 minutos (ou deixe em branco para usar a padrão).";
    return;
  }
  const duracao = duracaoDigitada || duracaoDasAulas(idiomaValido(idioma));
  const horaFim = somarMinutos(hora, duracao);
  // Horário que já começou: o professor está registrando uma aula que aconteceu
  // (já terminou: entra concluída) ou que está acontecendo agora (fica em andamento
  // até o fim do horário e então é concluída sozinha)
  const jaComecou = horarioJaPassou(data, hora);
  const realizada = jaComecou && horarioJaPassou(data, horaFim);
  const emAndamentoAgora = jaComecou && !realizada;

  const inicio = minutosDoHorario(hora), fim = inicio + duracao;
  const choque = aulasQueOcupam(data, hora).find((a) =>
    minutosDoHorario(a.horaInicio) < fim && minutosDoHorario(a.horaFim || somarMinutos(a.horaInicio, duracao)) > inicio);
  if (choque) {
    status.textContent = STATUS_QUE_OCUPAM.includes(choque.status)
      ? `Esse horário bate com a aula de ${choque.alunoNome} às ${choque.horaInicio}.`
      : `Nesse horário já houve um agendamento: aula de ${choque.alunoNome} às ${choque.horaInicio} (${legendaStatusAula(choque.status).toLowerCase()}).`;
    return;
  }

  // Confirmação pelo WhatsApp do aluno: a aba é aberta antes do "await" (senão o
  // celular bloqueia o popup) e só recebe o endereço depois de a aula ser gravada
  const enviarWhatsapp = !jaComecou && !document.getElementById("marcar-whatsapp-wrap").hidden &&
    document.getElementById("marcar-whatsapp").checked;
  const linkConfirmacao = enviarWhatsapp
    ? linkWhatsapp(telefoneDoAluno(aluno.id), mensagemConfirmacaoPeloProfessor(aluno.nome, data, hora, modalidade, idioma, reposicao))
    : null;
  const abaWhatsapp = linkConfirmacao ? window.open("", "_blank") : null;

  status.textContent = jaComecou ? "Registrando..." : "Marcando...";
  let aulaId;
  try {
    // "Outro horário" fora dos horários livres: os próximos horários do dia se ajustam a ela
    const foraDaGrade = horarioManualMarcar && !horariosLivresDoDia(data, idiomaValido(idioma)).includes(hora);
    aulaId = await agendarAula(professorIdAtual, data, hora, horaFim, modalidade, aluno.id, aluno.nome, reposicao, idioma, "agendada", false, foraDaGrade);
  } catch (e) {
    console.error(e);
    if (abaWhatsapp) abaWhatsapp.close();
    status.textContent = e.message && /reservado/.test(e.message) ? e.message : "Não foi possível marcar a aula. Tente novamente.";
    return;
  }
  if (abaWhatsapp) abaWhatsapp.location = linkConfirmacao;
  if (realizada) {
    // A aula é criada como "agendada" (como qualquer aula marcada pelo professor) e
    // logo concluída. Se essa segunda gravação falhar, ela aparece em "aulas para
    // confirmar", onde o professor confirma com um clique.
    await db.collection("aulas").doc(aulaId).update({ status: "concluida" })
      .catch((e) => console.warn("Não foi possível marcar a aula como realizada:", e));
  } else if (emAndamentoAgora) {
    await db.collection("aulas").doc(aulaId).update({ concluirAoTerminar: true })
      .catch((e) => console.warn("Não foi possível marcar a aula para concluir no fim:", e));
  }
  if (alunosCache.some((a) => a.id === aluno.id)) {
    const oQue = reposicao ? "uma reposição" : "uma aula";
    const texto = jaComecou
      ? `Seu professor registrou ${oQue} de ${IDIOMAS[idiomaValido(idioma)].nome} ${realizada ? "realizada" : "em andamento"} em ${formatarDataBR(data)} às ${hora}.`
      : `Seu professor marcou ${oQue} de ${IDIOMAS[idiomaValido(idioma)].nome} para você: ${formatarDataBR(data)} às ${hora}.`;
    db.collection("usuarios").doc(aluno.id).collection("notificacoes")
      .add(notificacaoParaAluno("aula-marcada", texto, idioma))
      .catch((e) => console.warn("Não foi possível avisar o aluno da aula marcada:", e));
  }
  fecharMarcarAula();
}
