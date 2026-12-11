console.log("faceapi =", faceapi);

const APPS_SCRIPT_URL =
'https://script.google.com/macros/s/AKfycbxEU0xzZz833Bqv7CxV-PdTVIjxRrl27lNgSG0upZ07rnXaAkULhGGuehxbpU2-K1oyOQ/exec';

const video =
  document.getElementById('video');

const resultado =
  document.getElementById('resultado');

const somSucesso =
  new Audio(
    "https://actions.google.com/sounds/v1/alarms/beep_short.ogg"
  );

const somDuplicado =
  new Audio(
    "https://actions.google.com/sounds/v1/emergency/emergency_siren_short_burst.ogg"
  );

const somErro =
  new Audio(
    "https://actions.google.com/sounds/v1/alarms/alarm_clock.ogg"
  );


let intervaloReconhecimento = null;

let cicloEmAndamento = false;

let faceMatcher = null;

let ultimoEnviado = "";

// Cache administrativo: somente presenças confirmadas, sem dados biométricos.
const CHAVE_CACHE_PRESENCA = "presenca.confirmada.v1";
const VALIDADE_CONTEXTO = 60000;
let contextoPresenca = null;
let contextoAtualizado = 0;
let ultimaConsultaContexto = 0;
let consultaContexto = null;
let sequenciaContexto = 0;
let sequenciaAplicada = 0;
let presencasConfirmadas = new Set();

function diaPresenca() {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric"
  }).format(new Date());
}

function chavePresenca(id, tipoPessoa) {
  return JSON.stringify([String(tipoPessoa), String(id)]);
}

function contextoValido() {
  return contextoPresenca && contextoPresenca.sessao &&
    contextoPresenca.dia === diaPresenca() &&
    Date.now() - contextoAtualizado < VALIDADE_CONTEXTO;
}

function aplicarContextoPresenca(dados, sequencia) {
  if (sequencia < sequenciaAplicada || !dados || typeof dados.dia !== "string" ||
      typeof dados.sessao !== "string") return false;
  sequenciaAplicada = sequencia;
  const mudou = !contextoPresenca || contextoPresenca.dia !== dados.dia ||
    contextoPresenca.sessao !== dados.sessao;
  contextoPresenca = { dia: dados.dia, sessao: dados.sessao };
  contextoAtualizado = Date.now();
  if (mudou) {
    ultimoEnviado = "";
    presencasConfirmadas = new Set();
    try {
      const salvo = JSON.parse(localStorage.getItem(CHAVE_CACHE_PRESENCA) || "null");
      if (dados.sessao && salvo && salvo.dia === dados.dia &&
          salvo.sessao === dados.sessao && Array.isArray(salvo.ids)) {
        presencasConfirmadas = new Set(salvo.ids.filter(x => typeof x === "string"));
      } else {
        localStorage.removeItem(CHAVE_CACHE_PRESENCA);
      }
    } catch (_) { /* O cache em memória continua funcionando. */ }
  }
  return true;
}

function memorizarPresenca(id, tipoPessoa) {
  if (!contextoValido()) return;
  presencasConfirmadas.add(chavePresenca(id, tipoPessoa));
  try {
    localStorage.setItem(CHAVE_CACHE_PRESENCA, JSON.stringify({
      ...contextoPresenca, ids: [...presencasConfirmadas]
    }));
  } catch (_) { /* Armazenamento local indisponível: usa memória. */ }
}

async function consultarContextoPresenca(id, tipoPessoa) {
  const sequencia = ++sequenciaContexto;
  const parametros = new URLSearchParams({ acao: "presencaContexto" });
  if (id !== undefined) {
    parametros.set("id", String(id));
    parametros.set("tipoPessoa", String(tipoPessoa));
  }
  const resposta = await fetch(APPS_SCRIPT_URL + "?" + parametros, { cache: "no-store" });
  if (!resposta.ok) throw new Error("Contexto de presença indisponível");
  const dados = await resposta.json();
  if (!dados || typeof dados.dia !== "string" || typeof dados.sessao !== "string") {
    throw new Error("Contexto de presença inválido");
  }
  const aplicado = aplicarContextoPresenca(dados, sequencia);
  return { dados, aplicado };
}

function atualizarContextoPresenca() {
  if (consultaContexto || Date.now() - ultimaConsultaContexto < 60000) return;
  ultimaConsultaContexto = Date.now();
  consultaContexto = consultarContextoPresenca()
    .catch(err => console.warn("Cache de presença indisponível:", err))
    .finally(() => { consultaContexto = null; });
}

let processando = false;

let bloqueado = false;

let cameraAtual = "user";

let telefonesPorId = {};

let tiposPorId = {};

let limiteMembro = 0.40;
let limiteVisitante = 0.34;
let margemVisitante = 0.08;
let margemMembro = 0.04;

window.addEventListener(
  "load",
  () => {

    document
      .getElementById(
        "btnCamera"
      )
      .innerHTML =
        "📱 Frontal";

  }
);

async function iniciar() {

  console.log("INICIOU");
  
  resultado.innerHTML =
  'Carregando modelos...';

  await Promise.all([

    faceapi.nets.tinyFaceDetector.loadFromUri('./weights'),

    faceapi.nets.faceLandmark68Net.loadFromUri('./weights'),

    faceapi.nets.faceRecognitionNet.loadFromUri('./weights')

  ]);

  

resultado.innerHTML =
  "Carregando descritores...";

const membros =
  await fetch(
    APPS_SCRIPT_URL + "?acao=descritores"
  )
  .then(r => r.json());

const descritores = [];

telefonesPorId = {};

for (const membro of membros) {

  telefonesPorId[String(membro.id)] =
    String(membro.telefone || "");

  tiposPorId[String(membro.id)] =
  String(membro.tipoPessoa || "MEMBRO");

  descritores.push(
    new faceapi.LabeledFaceDescriptors(
      String(membro.id) + "|" + String(membro.nome),
      [
        new Float32Array(
          membro.descriptor
        )
      ]
    )
  );

}

faceMatcher =
  new faceapi.FaceMatcher(
    descritores,
    0.6
  );

  resultado.innerHTML =
  'Aguardando reconhecimento...';

  atualizarContextoPresenca();
  iniciarCamera();

}

async function iniciarCamera(){

  mostrarMolduraRosto(null);
  try {

    if (video.srcObject) {

      video.srcObject
        .getTracks()
        .forEach(
          track => track.stop()
        );

    }

    const stream =
      await navigator.mediaDevices.getUserMedia({

        video: {
          facingMode:
            cameraAtual
        },

        audio: false

      });

    console.log(
      "Câmera iniciada:",
      cameraAtual
    );

    video.srcObject =
      stream;

    await video.play();

  } catch(err){

    console.error(
      "Erro câmera:",
      err
    );

  }

}

// Área central de captura: a moldura e o recorte usam a mesma geometria.
const proporcaoAreaCaptura = { largura: 0.64, altura: 0.76 };
let molduraCaptura = null;
let molduraRosto = null;
let etiquetaPresenca = null;

// Anotação visual do resultado do detector existente, sem alterar a identificação.
function obterCaixaVisual(box, area) {
  if (!box || !area) return null;
  const { x, y, width, height } = box;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const esquerda = Math.max(0, x);
  const topo = Math.max(0, y);
  const direita = Math.min(area.largura, x + width);
  const base = Math.min(area.altura, y + height);
  if (direita <= esquerda || base <= topo) return null;
  return { x: area.x + esquerda, y: area.y + topo,
    largura: direita - esquerda, altura: base - topo };
}

function mostrarMolduraRosto(caixa, area) {
  if (etiquetaPresenca) { etiquetaPresenca.textContent = ""; etiquetaPresenca.style.display = "none"; }
  if (!caixa || !area) {
    if (molduraRosto) molduraRosto.style.display = "none";
    return;
  }
  const container = video.parentElement;
  if (!molduraRosto) {
    molduraRosto = document.createElement("div");
    molduraRosto.setAttribute("aria-hidden", "true");
    Object.assign(molduraRosto.style, {
      position: "absolute", pointerEvents: "none", boxSizing: "border-box",
      border: "3px solid #ffdf65", borderRadius: "6px", zIndex: "10",
      boxShadow: "0 0 0 1px rgba(0,0,0,.7)"
    });
    etiquetaPresenca = document.createElement("span");
    Object.assign(etiquetaPresenca.style, {
      position: "absolute", left: "50%", top: "100%", transform: "translateX(-50%)",
      marginTop: "3px", padding: "4px 7px", borderRadius: "4px", background: "#ffdf65",
      color: "#171717", font: "600 12px/1.25 sans-serif", textAlign: "center",
      minWidth: "100%", maxWidth: "180px", width: "max-content", display: "none"
    });
    molduraRosto.appendChild(etiquetaPresenca);
    container.appendChild(molduraRosto);
  }
  const r = container.getBoundingClientRect();
  const escalaX = area.larguraTela / area.largura;
  const escalaY = area.alturaTela / area.altura;
  Object.assign(molduraRosto.style, {
    display: "block",
    left: (area.esquerdaTela - r.left + (caixa.x - area.x) * escalaX) + "px",
    top: (area.topoTela - r.top + (caixa.y - area.y) * escalaY) + "px",
    width: (caixa.largura * escalaX) + "px",
    height: (caixa.altura * escalaY) + "px"
  });
}

// Efeito visual aplicado apenas na fotografia exportada.
// Mantém o quadro original e o detector inalterados.
function aplicarDesfoqueFoto(ctx, quadro, caixa, largura, altura) {
  const raio = Math.max(5, Math.round(Math.min(largura, altura) * 0.025));
  const fundo = document.createElement("canvas");
  fundo.width = largura;
  fundo.height = altura;
  const fctx = fundo.getContext("2d");

  // A versão reduzida funciona também em navegadores sem Canvas filter.
  const reduzido = document.createElement("canvas");
  reduzido.width = Math.max(1, Math.round(largura / raio));
  reduzido.height = Math.max(1, Math.round(altura / raio));
  const rctx = reduzido.getContext("2d");
  rctx.imageSmoothingEnabled = true;
  rctx.imageSmoothingQuality = "high";
  rctx.drawImage(quadro, 0, 0, reduzido.width, reduzido.height);
  fctx.imageSmoothingEnabled = true;
  fctx.imageSmoothingQuality = "high";
  fctx.drawImage(reduzido, 0, 0, largura, altura);

  // Suaviza o fundo ainda mais, se o navegador oferecer esse recurso.
  if (typeof ctx.filter === "string") {
    ctx.save();
    ctx.filter = `blur(${raio * 0.55}px)`;
    // Expande levemente o fundo para evitar bordas transparentes.
    const margem = raio * 2;
    ctx.drawImage(fundo, -margem, -margem, largura + 2 * margem, altura + 2 * margem);
    ctx.restore();
  } else {
    ctx.drawImage(fundo, 0, 0);
  }

  // Se a posição não estiver disponível, mantém somente o fundo desfocado.
  if (!caixa || ![caixa.x, caixa.y, caixa.largura, caixa.altura].every(Number.isFinite) ||
      caixa.largura <= 0 || caixa.altura <= 0) return;

  const nitido = document.createElement("canvas");
  nitido.width = largura;
  nitido.height = altura;
  const nctx = nitido.getContext("2d");
  nctx.drawImage(quadro, 0, 0);
  // Transição elíptica suave, sem desenhar contornos sobre o rosto.
  const cx = caixa.x + caixa.largura / 2;
  const cy = caixa.y + caixa.altura / 2;
  const rx = caixa.largura * 0.88;
  const ry = caixa.altura * 0.88;
  nctx.save();
  nctx.globalCompositeOperation = "destination-in";
  nctx.translate(cx, cy);
  nctx.scale(rx, ry);
  const mascara = nctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  mascara.addColorStop(0, "rgba(0,0,0,1)");
  mascara.addColorStop(0.82, "rgba(0,0,0,1)");
  mascara.addColorStop(1, "rgba(0,0,0,0)");
  nctx.fillStyle = mascara;
  nctx.fillRect(-cx / rx, -cy / ry, largura / rx, altura / ry);
  nctx.restore();
  ctx.drawImage(nitido, 0, 0);
}

function obterAreaCaptura(largura, altura) {
  const r = video.getBoundingClientRect();
  const estilo = getComputedStyle(video);
  const bordaX = parseFloat(estilo.borderLeftWidth) || 0;
  const bordaY = parseFloat(estilo.borderTopWidth) || 0;
  const w = r.width - bordaX - (parseFloat(estilo.borderRightWidth) || 0);
  const h = r.height - bordaY - (parseFloat(estilo.borderBottomWidth) || 0);
  if (!(w > 0 && h > 0 && largura > 0 && altura > 0)) return null;

  // O CSS atual usa object-fit: cover e object-position central (padrão).
  const escala = Math.max(w / largura, h / altura);
  const deslocX = (w - largura * escala) / 2;
  const deslocY = (h - altura * escala) / 2;
  const xTela = w * (1 - proporcaoAreaCaptura.largura) / 2;
  const yTela = h * (1 - proporcaoAreaCaptura.altura) / 2;
  const x = Math.max(0, Math.ceil((xTela - deslocX) / escala));
  const y = Math.max(0, Math.ceil((yTela - deslocY) / escala));
  const fimX = Math.min(largura, Math.floor((w - xTela - deslocX) / escala));
  const fimY = Math.min(altura, Math.floor((h - yTela - deslocY) / escala));
  if (fimX <= x || fimY <= y) return null;
  return {
    x, y, largura: fimX - x, altura: fimY - y,
    esquerdaTela: r.left + bordaX + deslocX + x * escala,
    topoTela: r.top + bordaY + deslocY + y * escala,
    larguraTela: (fimX - x) * escala,
    alturaTela: (fimY - y) * escala
  };
}

function atualizarMolduraCaptura(area) {
  const container = video.parentElement;
  if (!molduraCaptura) {
    molduraCaptura = document.createElement("div");
    molduraCaptura.setAttribute("aria-hidden", "true");
    Object.assign(molduraCaptura.style, {
      position: "absolute", pointerEvents: "none", boxSizing: "border-box",
      border: "2px dashed rgba(255,255,255,0.95)", borderRadius: "12px",
      boxShadow: "0 0 0 100vmax rgba(0,0,0,0.35)", zIndex: "9"
    });
    container.appendChild(molduraCaptura);
    const subtitulo = document.querySelector(".subtitulo");
    if (subtitulo) subtitulo.textContent = "Posicione seu rosto dentro da moldura";
  }
  if (!area) {
    molduraCaptura.style.display = "none";
    return;
  }
  const r = container.getBoundingClientRect();
  Object.assign(molduraCaptura.style, {
    display: "block",
    left: (area.esquerdaTela - r.left) + "px",
    top: (area.topoTela - r.top) + "px",
    width: area.larguraTela + "px",
    height: area.alturaTela + "px"
  });
}

function sincronizarMolduraCaptura() {
  mostrarMolduraRosto(null);
  atualizarMolduraCaptura(obterAreaCaptura(video.videoWidth, video.videoHeight));
}
video.addEventListener("loadedmetadata", sincronizarMolduraCaptura);
video.addEventListener("resize", sincronizarMolduraCaptura);
window.addEventListener("resize", sincronizarMolduraCaptura);
if (typeof ResizeObserver !== "undefined") {
  const observadorAreaCaptura = new ResizeObserver(sincronizarMolduraCaptura);
  observadorAreaCaptura.observe(video);
}

video.addEventListener(
  'play',
  () => {

    if(intervaloReconhecimento){
      return;
    }

    console.log(
      "Criando intervalo"
    );

    
    intervaloReconhecimento = setInterval(

      async () => {

        if (!faceMatcher) return;

        if (bloqueado || processando || cicloEmAndamento) return;

        cicloEmAndamento = true;
        atualizarContextoPresenca();

        try {

        // Preserva um único quadro para todo o ciclo.
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) { mostrarMolduraRosto(null); return; }

        const quadro = document.createElement("canvas");
        quadro.width = video.videoWidth;
        quadro.height = video.videoHeight;
        const instanteCaptura = new Date();
        quadro.getContext("2d").drawImage(video, 0, 0, quadro.width, quadro.height);

        const areaCaptura = obterAreaCaptura(quadro.width, quadro.height);
        atualizarMolduraCaptura(areaCaptura);
        if (!areaCaptura) { mostrarMolduraRosto(null); return; }
        const streamDoQuadro = video.srcObject;

        // Somente os pixels dentro da área são encaminhados ao processamento.
        // O quadro completo permanece intacto para a fotografia do registro.
        const recorteCaptura = document.createElement("canvas");
        recorteCaptura.width = areaCaptura.largura;
        recorteCaptura.height = areaCaptura.altura;
        recorteCaptura.getContext("2d").drawImage(
          quadro, areaCaptura.x, areaCaptura.y,
          areaCaptura.largura, areaCaptura.altura,
          0, 0, recorteCaptura.width, recorteCaptura.height
        );

        const deteccao =
          await faceapi
            .detectSingleFace(
              recorteCaptura,
              new faceapi.TinyFaceDetectorOptions({
                inputSize: 416,
                scoreThreshold: 0.6
              })
            )
            .withFaceLandmarks()
            .withFaceDescriptor();

        // Apenas desenha a caixa já fornecida pelo detector, no quadro original.
        const caixaVisual = obterCaixaVisual(deteccao?.detection?.box, areaCaptura);
        if (video.srcObject === streamDoQuadro && video.readyState >= 2 &&
            video.videoWidth === quadro.width && video.videoHeight === quadro.height) {
          const areaAtual = obterAreaCaptura(quadro.width, quadro.height);
          const mesmaArea = areaAtual && ["x", "y", "largura", "altura"].every(k => areaAtual[k] === areaCaptura[k]);
          mostrarMolduraRosto(mesmaArea ? caixaVisual : null, areaAtual);
        }

        if (bloqueado || processando) return;

        const scanner =
  document.querySelector(
    ".scanner"
  );

       if (!deteccao) {

  ultimoEnviado = "";

  scanner.classList.remove(
    "ativo"
  );


  return;

}


scanner.classList.add(
  "ativo"
);
      

       let resultados = [];

for (const item of faceMatcher.labeledDescriptors) {

  for (const descriptorBase of item.descriptors) {

    resultados.push({
      label: item.label,
      distance: faceapi.euclideanDistance(
        deteccao.descriptor,
        descriptorBase
      )
    });

  }

}

resultados.sort(
  (a, b) => a.distance - b.distance
);

const melhor =
  resultados[0];

const segundoMelhor =
  resultados[1];

if (!melhor) {
  return;
}

const partes =
  melhor.label.split("|");

const id =
  partes[0];

const nome =
  partes[1];

const telefone =
  telefonesPorId[String(id)] || "";

const tipoPessoa =
  tiposPorId[String(id)] || "MEMBRO";

const limiteReconhecimento =
  tipoPessoa === "VISITANTE"
    ? limiteVisitante
    : limiteMembro;

const diferencaSegundo =
  segundoMelhor
    ? segundoMelhor.distance - melhor.distance
    : 1;

const margemMinima =
  tipoPessoa === "VISITANTE"
    ? margemVisitante
    : margemMembro;

atualizarDebugReconhecimento(
  melhor,
  segundoMelhor,
  tipoPessoa,
  limiteReconhecimento,
  margemMinima
);

if (
  melhor.distance < limiteReconhecimento &&
  diferencaSegundo >= margemMinima
) {

  const chaveAtual = chavePresenca(id, tipoPessoa);
  if (contextoValido() && presencasConfirmadas.has(chaveAtual)) {
    if (etiquetaPresenca && molduraRosto && molduraRosto.style.display !== "none") {
      etiquetaPresenca.textContent = nome;
      etiquetaPresenca.style.display = "block";
    }
    resultado.textContent = "✓ Presença já registrada — " + nome;
    ultimoEnviado = "";
    return;
  }

  resultado.innerHTML =
  `
  <div class="cardReconhecido">

    <div class="tituloReconhecido">
      ✓ ${tipoPessoa === "VISITANTE" ? "VISITANTE IDENTIFICADO" : "IRMÃO IDENTIFICADO"}
    </div>

    <div class="nomeReconhecido">
      ${nome}
    </div>

    <div class="scoreReconhecido">
      Confiança: ${Math.round((1 - melhor.distance) * 100)}%
    </div>

  </div>
  `;

  const chaveTentativa = JSON.stringify([diaPresenca(), contextoPresenca?.sessao || "", chaveAtual]);
  if (ultimoEnviado !== chaveTentativa) {

    bloqueado = true;

    ultimoEnviado = chaveTentativa;

    mostrarProcessando(nome);

    setTimeout(() => {

      processarPresenca(
        id,
        nome,
        telefone,
        tipoPessoa,
        quadro,
        instanteCaptura,
        caixaVisual
      );

    }, 500);

  }

} else {

  ultimoEnviado = "";
  resultado.innerHTML =
    "Pessoa não cadastrada";

}

        } catch (err) {
          mostrarMolduraRosto(null);
          console.error("Erro no ciclo de processamento:", err);
        } finally {
          cicloEmAndamento = false;
        }

      },

      250  //Tentando reduzir o tempo de "Processando" reduziu de 1000 para 250

    );

  }

);

async function processarPresenca(
  id,
  nome,
  telefone,
  tipoPessoa,
  quadro,
  instanteCaptura,
  caixaVisual
){

  if(processando){
  return;
}

processando = true;

  await registrarPresenca(
  id,
  nome,
  telefone,
  tipoPessoa,
  quadro,
  instanteCaptura,
  caixaVisual
);

  await new Promise(
    r => setTimeout(r,2000) //Tentando reduzir o tempo de "Precessando" reduziu de 1500 para 200
  );


  try {

    let idStatus = "";
    let status = "";
    try {
      const { dados, aplicado } = await consultarContextoPresenca(id, tipoPessoa);
      idStatus = String(dados.id || "");
      status = String(dados.status || "").trim().toUpperCase();
      if (aplicado && idStatus === String(id) && dados.confirmado === true &&
          (status === "OK" || status === "DUPLICADO")) {
        memorizarPresenca(id, tipoPessoa);
      }
    } catch (err) {
      // Compatibilidade com a implantação anterior; não alimenta o cache.
      const resposta = (await fetch(APPS_SCRIPT_URL + "?acao=status&id=" +
        encodeURIComponent(id), { cache: "no-store" }).then(r => r.text())).trim();
      const partes = resposta.split("|");
      idStatus = partes[0];
      status = String(partes[1] || "").trim().toUpperCase();
    }

await new Promise(r => setTimeout(r, 100)); //Tentando reduzir o tempo de "Precessando" reduziu de 1000 para 100

if (idStatus !== id) {

  console.log(
    "Status de outro membro:",
    idStatus
  );
  
  processando = false;

  bloqueado = false;

  esconderProcessando();

  return;

}    

if (status === "OK") {

  mostrarStatus(
    "✅ PRESENÇA REGISTRADA",
    nome,
    "rgba(0,100,40,0.85)"
  );

  tocarBip();

}
else if (status === "DUPLICADO") {

  mostrarStatus(
    "⚠ PRESENÇA DUPLICADA",
    nome,
    "rgba(160,120,0,0.85)"
  );
  tocarDuplicado();

}
else if (status === "SEM_SESSAO") {

  mostrarStatus(
    "❌ SEM SESSÃO",
    "",
    "rgba(120,0,0,0.85)"
  );
  tocarErro();

}
else {

  mostrarStatus(
    "❓ STATUS DESCONHECIDO",
    status,
    "#444444"
  );

}

  } catch(err){

    console.error(err);

  }

  setTimeout(() => {

    esconderProcessando();

    bloqueado = false;

    processando = false;

  },3000);

}

async function registrarPresenca(id, nome, telefone, tipoPessoa, quadro, instanteCaptura, caixaVisual) {

  try {

    const imagem =
      capturarFrameBase64(quadro, instanteCaptura, caixaVisual);

    await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      mode: "no-cors",
      body: JSON.stringify({
        id: id,
        nome: nome,
        telefone: telefone,
        tipoPessoa: tipoPessoa,
        image: imagem.split(",")[1]
      })
    });

    console.log(
      "Presença registrada:",
      nome
    );

  } catch(err) {

    console.error(err);

  }

}

async function trocarCamera(){

  cameraAtual =
    cameraAtual === "user"
      ? "environment"
      : "user";

  document
    .getElementById(
      "btnCamera"
    )
    .innerHTML =
      cameraAtual === "user"
      ? "📱 Frontal"
      : "📷 Traseira";

  await iniciarCamera();

}


function tocarBip(){

  somSucesso.currentTime = 0;

  somSucesso.play();

}

function tocarDuplicado(){

  somDuplicado.currentTime = 0;

  somDuplicado.play();

}

function tocarErro(){

  somErro.currentTime = 0;

  somErro.play();

}

function tocarProcessando(){

  const ctx =
    new AudioContext();

  const osc =
    ctx.createOscillator();

  const gain =
    ctx.createGain();

  osc.type = "sine";

  osc.frequency.setValueAtTime(
    300,
    ctx.currentTime
  );

  osc.frequency.linearRampToValueAtTime(
    700,
    ctx.currentTime + 0.25
  );

  gain.gain.setValueAtTime(
    0.05,
    ctx.currentTime
  );

  osc.connect(gain);

  gain.connect(
    ctx.destination
  );

  osc.start();

  osc.stop(
    ctx.currentTime + 0.3
  );

}

function mostrarProcessando(nome){

  tocarProcessando();

  const tela =
    document.getElementById(
      "processando"
    );

  tela.style.background =
    "";

  document
    .querySelector(
      "#processando h1"
    )
    .innerHTML =
      "⏳ PROCESSANDO";

  document
    .getElementById(
      "nomeProcessando"
    )
    .innerHTML =
      nome;

  tela.classList.add(
    "mostrar"
  );

}

function esconderProcessando(){

  mostrarMolduraRosto(null);

  document
    .getElementById(
      "processando"
    )
    .classList.remove(
      "mostrar"
    );

}

function mostrarStatus(titulo, nome, cor){

  const tela =
    document.getElementById(
      "processando"
    );

  tela.style.background =
    cor;

  document
    .querySelector(
      "#processando h1"
    )
    .innerHTML =
      titulo;

  document
    .getElementById(
      "nomeProcessando"
    )
    .innerHTML =
      nome;

  tela.classList.add(
    "mostrar"
  );

}



function capturarFrameBase64(quadro, instanteCaptura, caixaVisual) {

  const canvas = document.createElement("canvas");

  canvas.width = quadro.width;
  canvas.height = quadro.height;

  const ctx = canvas.getContext("2d");

  const largura = canvas.width;
  const altura = canvas.height;

  // Aplica o efeito somente na cópia de exportação, antes da moldura azul e do horário.
  aplicarDesfoqueFoto(ctx, quadro, caixaVisual, largura, altura);

  // Data e hora da captura, no fuso de Brasília.
  const agora = instanteCaptura;

  const data = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(agora);

  const hora = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).format(agora);

  // Função para desenhar retângulos arredondados
  function retanguloArredondado(x, y, w, h, r) {
    const raio = Math.min(r, w / 2, h / 2);

    ctx.beginPath();
    ctx.moveTo(x + raio, y);
    ctx.lineTo(x + w - raio, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + raio);
    ctx.lineTo(x + w, y + h - raio);
    ctx.quadraticCurveTo(x + w, y + h, x + w - raio, y + h);
    ctx.lineTo(x + raio, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - raio);
    ctx.lineTo(x, y + raio);
    ctx.quadraticCurveTo(x, y, x + raio, y);
    ctx.closePath();
  }

  // ====================================
  // MOLDURA AZUL DA FOTOGRAFIA
  // ====================================

  const espessura = Math.max(5, largura * 0.012);
  const raioMoldura = largura * 0.035;

  ctx.save();

  const gradienteMoldura = ctx.createLinearGradient(
    0, 0, largura, altura
  );

  gradienteMoldura.addColorStop(0, "rgba(110, 205, 255, 0.90)");
  gradienteMoldura.addColorStop(0.5, "rgba(18, 105, 185, 0.75)");
  gradienteMoldura.addColorStop(1, "rgba(120, 215, 255, 0.90)");

  retanguloArredondado(
    espessura / 2,
    espessura / 2,
    largura - espessura,
    altura - espessura,
    raioMoldura
  );

  ctx.strokeStyle = gradienteMoldura;
  ctx.lineWidth = espessura;
  ctx.stroke();

  // Linha interna fina
  retanguloArredondado(
    espessura * 1.5,
    espessura * 1.5,
    largura - espessura * 3,
    altura - espessura * 3,
    raioMoldura * 0.8
  );

  ctx.strokeStyle = "rgba(210, 240, 255, 0.50)";
  ctx.lineWidth = Math.max(1, largura * 0.002);
  ctx.stroke();

  ctx.restore();

  // ====================================
  // CARD AZUL INFERIOR
  // ====================================

  const margem = largura * 0.04;

  const cardX = margem;
  const cardLargura = largura - margem * 2;
  const cardAltura = Math.max(46, altura * 0.105);
  const cardY = altura - cardAltura - margem;

  const raioCard = Math.min(22, cardAltura * 0.25);

  ctx.save();

  // Sombra suave
  ctx.shadowColor = "rgba(0, 20, 50, 0.45)";
  ctx.shadowBlur = largura * 0.018;
  ctx.shadowOffsetY = largura * 0.006;

  retanguloArredondado(
    cardX, cardY,
    cardLargura, cardAltura,
    raioCard
  );

  const gradienteCard = ctx.createLinearGradient(
    cardX, cardY,
    cardX + cardLargura,
    cardY + cardAltura
  );

  gradienteCard.addColorStop(0, "rgba(13, 71, 135, 0.82)");
  gradienteCard.addColorStop(1, "rgba(20, 125, 205, 0.65)");

  ctx.fillStyle = gradienteCard;
  ctx.fill();

  ctx.restore();

  // Borda do card
  retanguloArredondado(
    cardX, cardY,
    cardLargura, cardAltura,
    raioCard
  );

  ctx.strokeStyle = "rgba(190, 225, 255, 0.90)";
  ctx.lineWidth = Math.max(1, largura * 0.002);
  ctx.stroke();

  // ====================================
  // ÍCONES VETORIAIS
  // ====================================

  const tamanhoFonte = Math.max(12, largura * 0.038);
  const tamanhoIcone = tamanhoFonte * 1.05;

  const centroY = cardY + cardAltura / 2;

  function desenharCalendario(x, y, tamanho) {

    ctx.save();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = Math.max(1.5, tamanho * 0.10);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const topo = y - tamanho / 2;

    ctx.strokeRect(
      x,
      topo + tamanho * 0.15,
      tamanho,
      tamanho * 0.80
    );

    // Divisória
    ctx.beginPath();
    ctx.moveTo(x, topo + tamanho * 0.38);
    ctx.lineTo(x + tamanho, topo + tamanho * 0.38);

    // Argolas
    ctx.moveTo(x + tamanho * 0.25, topo);
    ctx.lineTo(x + tamanho * 0.25, topo + tamanho * 0.25);
    ctx.moveTo(x + tamanho * 0.75, topo);
    ctx.lineTo(x + tamanho * 0.75, topo + tamanho * 0.25);

    ctx.stroke();
    ctx.restore();
  }

  function desenharRelogio(x, y, tamanho) {

    ctx.save();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = Math.max(1.5, tamanho * 0.10);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    ctx.beginPath();
    ctx.arc(
      x + tamanho / 2,
      y,
      tamanho * 0.46,
      0,
      Math.PI * 2
    );

    // Ponteiros
    ctx.moveTo(x + tamanho / 2, y);
    ctx.lineTo(x + tamanho / 2, y - tamanho * 0.25);
    ctx.moveTo(x + tamanho / 2, y);
    ctx.lineTo(x + tamanho * 0.72, y + tamanho * 0.12);

    ctx.stroke();
    ctx.restore();
  }

  // ====================================
  // DATA E HORA
  // ====================================

  ctx.save();

  ctx.fillStyle = "#FFFFFF";
  ctx.font = "600 " + tamanhoFonte + "px Arial";
  ctx.textBaseline = "middle";

  const espacamento = tamanhoFonte * 0.45;

  const larguraData = ctx.measureText(data).width;
  const larguraHora = ctx.measureText(hora).width;

  const blocoData = tamanhoIcone + espacamento + larguraData;
  const blocoHora = tamanhoIcone + espacamento + larguraHora;

  const espacoDisponivel = cardLargura * 0.88;

  // Reduz proporcionalmente se a câmera gerar foto estreita
  const escala = Math.min(
    1,
    espacoDisponivel / (blocoData + blocoHora + tamanhoFonte)
  );

  const fonteFinal = tamanhoFonte * escala;
  const iconeFinal = tamanhoIcone * escala;
  const espacoFinal = espacamento * escala;

  ctx.font = "600 " + fonteFinal + "px Arial";

  // Data à esquerda
  const xData = cardX + cardLargura * 0.06;

  desenharCalendario(
    xData,
    centroY,
    iconeFinal
  );

  ctx.textAlign = "left";
  ctx.fillText(
    data,
    xData + iconeFinal + espacoFinal,
    centroY
  );

  // Hora à direita
  const xFimHora = cardX + cardLargura * 0.94;
  const xInicioHora =
    xFimHora - ctx.measureText(hora).width
    - espacoFinal - iconeFinal;

  desenharRelogio(
    xInicioHora,
    centroY,
    iconeFinal
  );

  ctx.textAlign = "left";
  ctx.fillText(
    hora,
    xInicioHora + iconeFinal + espacoFinal,
    centroY
  );

  ctx.restore();

  // Mantém qualidade e formato originais
  return canvas.toDataURL("image/jpeg", 0.7);

}



function aplicarAjustesReconhecimento() {

  limiteMembro =
    Number(document.getElementById("limiteMembro").value);

  limiteVisitante =
    Number(document.getElementById("limiteVisitante").value);

  margemMembro =
    Number(document.getElementById("margemMembro").value);

  margemVisitante =
    Number(document.getElementById("margemVisitante").value);

  alert(
    "Ajustes aplicados:\n\n" +
    "Membro: " + limiteMembro + "\n" +
    "Visitante: " + limiteVisitante + "\n" +
    "Margem membro: " + margemMembro + "\n" +
    "Margem visitante: " + margemVisitante
  );

}

function atualizarDebugReconhecimento(
  melhor,
  segundoMelhor,
  tipoPessoa,
  limiteReconhecimento,
  margemMinima
) {

  const debug =
    document.getElementById(
      "debugReconhecimento"
    );

  if (!debug) {
    return;
  }

  const distancia =
    melhor
      ? melhor.distance.toFixed(3)
      : "-";

  const segundo =
    segundoMelhor
      ? segundoMelhor.distance.toFixed(3)
      : "-";

  const margem =
    segundoMelhor
      ? (segundoMelhor.distance - melhor.distance).toFixed(3)
      : "-";

  debug.innerHTML =
    "Tipo: " + tipoPessoa + "\n" +
    "Distância: " + distancia + "\n" +
    "Segundo: " + segundo + "\n" +
    "Margem: " + margem + "\n" +
    "Limite usado: " + limiteReconhecimento + "\n" +
    "Margem mínima: " + margemMinima;

}

iniciar();
