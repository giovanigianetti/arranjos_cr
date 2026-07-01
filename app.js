const DATA_URLS = {
  metadata: 'data/metadata.json',
  main: 'data/credito_data_optimized.json.gz',
  fallback: 'data/credito_data_optimized.json',
  dictionary: 'data/dicionario_variaveis.csv'
};

const FIELD_LABELS = {
  ano: 'Ano',
  uf: 'UF',
  nm_rgint: 'Região Geográfica Intermediária',
  municipio: 'Município',
  porte_imovel: 'Porte do imóvel',
  tipificacao_car: 'Tipificação do CAR',
  car_contrata_credit: 'Contratou crédito',
  car_superior_uma_operacao: 'Mais de uma operação',
  multi_car: 'Multi-CAR',
  finalidade: 'Finalidade',
  atividade: 'Atividade',
  modalidade: 'Modalidade',
  produto: 'Produto',
  nome_programa: 'Programa',
  cod_imovel: 'Código do imóvel',
  status_imovel: 'Status do imóvel',
  area_ha: 'Área (ha)',
  m_fiscal: 'Módulos fiscais',
  condicao: 'Condição',
  cd_uf: 'Código UF',
  cod_municipio_ibge: 'Código IBGE',
  tipo_imovel: 'Tipo de imóvel',
  data_insercao_curupira: 'Data de inserção Curupira',
  id: 'ID',
  is_ti: 'TI',
  is_tq: 'TQ',
  is_fpnd: 'FPND',
  is_ucpi: 'UCPI',
  is_ucus_min: 'UCUS min.',
  is_area_mi: 'Área MI',
  vl_parc_credito: 'Valor de crédito',
  contratos: 'Contratos'
};

const DIMENSION_LABELS = {
  nome_programa: 'Programa',
  finalidade: 'Finalidade',
  atividade: 'Atividade',
  modalidade: 'Modalidade',
  produto: 'Produto',
  porte_imovel: 'Porte do imóvel',
  tipificacao_car: 'Tipificação do CAR',
  __total__: 'Total'
};

const TERRITORY_LABELS = {
  total: 'Total da amostra',
  uf: 'UF',
  nm_rgint: 'Região Geográfica Intermediária',
  municipio: 'Município'
};

const state = {
  metadata: null,
  rows: [],
  filtered: [],
  focusRows: [],
  dictionary: [],
  headers: [],
  filters: {},
  analyticRows: [],
  activeFilters: {},
  quickQuery: '',
  updateTimer: null,
  initialized: false
};

const numericFields = new Set(['area_ha', 'ano', 'vl_parc_credito', 'contratos', 'cod_municipio_ibge']);

const $ = (id) => document.getElementById(id);
const safeLabel = (value) => (value === undefined || value === null || String(value).trim() === '') ? 'Não informado' : String(value).trim();
const toNumber = (value) => {
  if (value === null || value === undefined || value === '') return 0;
  const text = String(value).trim();
  if (!text) return 0;
  let normalized = text;
  if (text.includes(',') && text.includes('.')) {
    normalized = text.replace(/\./g, '').replace(',', '.');
  } else if (text.includes(',')) {
    normalized = text.replace(',', '.');
  }
  const n = Number(normalized);
  return Number.isNaN(n) ? 0 : n;
};
const formatNumber = (value, digits = 0) => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value || 0);
const formatCurrency = (value) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(value || 0);
const formatPercent = (value) => `${formatNumber((value || 0) * 100, 1)}%`;
const metricField = () => $('metric-select').value === 'contratos' ? 'contratos' : 'vl_parc_credito';
const metricLabel = () => $('metric-select').value === 'contratos' ? 'Contratos' : 'Valor de crédito';
const metricFormat = (value) => $('metric-select').value === 'contratos' ? formatNumber(value, 0) : formatCurrency(value);

function parseCSV(text) {
  if (!text) return [];
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        field += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        row.push(field);
        field = '';
      } else if (char === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (char === '\r') {
        // ignora; o \n conclui a linha
      } else {
        field += char;
      }
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(r => r.some(v => v !== ''));
}

function csvRowsToObjects(parsed) {
  if (!parsed.length) return { headers: [], rows: [] };
  const headers = parsed[0].map((h, i) => (i === 0 ? h.replace(/^\uFEFF/, '') : h));
  const rows = parsed.slice(1).map(values => {
    const obj = {};
    headers.forEach((h, i) => {
      obj[h] = values[i] ?? '';
    });
    return obj;
  });
  return { headers, rows };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function downloadText(filename, text, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function toCSV(rows, headers) {
  const escape = (value) => {
    const text = String(value ?? '');
    if (/[",\n\r;]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
    return text;
  };
  return '\uFEFF' + [headers.map(escape).join(','), ...rows.map(r => headers.map(h => escape(r[h])).join(','))].join('\n');
}

async function fetchOptimizedJson(gzipUrl, fallbackUrl) {
  if ('DecompressionStream' in window) {
    try {
      const response = await fetch(gzipUrl, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`${response.status}`);
      const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
      const text = await new Response(stream).text();
      return JSON.parse(text);
    } catch (error) {
      console.warn('Falha ao carregar a versão gzip; tentando JSON de fallback.', error);
    }
  }

  const fallbackResponse = await fetch(fallbackUrl, { cache: 'no-cache' });
  if (!fallbackResponse.ok) {
    throw new Error(`Arquivo otimizado não encontrado: ${gzipUrl} ou ${fallbackUrl}`);
  }
  return fallbackResponse.json();
}

function decodeOptimizedRows(data) {
  const rows = new Array(data.row_count || 0);
  const columns = data.columns || {};
  const dictionaries = data.dictionaries || {};
  const categoricalFields = data.categorical_fields || [];
  const numericFieldsLocal = data.numeric_fields || [];

  for (let i = 0; i < rows.length; i++) rows[i] = {};

  categoricalFields.forEach(field => {
    const col = columns[field] || [];
    const dict = dictionaries[field] || [];
    for (let i = 0; i < rows.length; i++) {
      const code = col[i];
      if (field === 'cod_imovel') {
        rows[i][field] = `CAR_${String((Number(code) || 0) + 1).padStart(6, '0')}`;
      } else {
        rows[i][field] = dict[code] ?? '';
      }
    }
  });

  numericFieldsLocal.forEach(field => {
    const col = columns[field] || [];
    for (let i = 0; i < rows.length; i++) rows[i][field] = col[i] ?? 0;
  });

  return rows;
}

async function loadDashboard() {
  try {
    $('load-status').textContent = 'Carregando metadados…';
    const metadata = await fetch(DATA_URLS.metadata, { cache: 'no-cache' }).then(r => r.json());
    state.metadata = metadata;
    $('period-label').textContent = `${metadata.periodo.min}–${metadata.periodo.max}`;

    $('load-status').textContent = 'Carregando base otimizada compactada…';
    const optimized = await fetchOptimizedJson(metadata.main_file || DATA_URLS.main, metadata.main_file_fallback || DATA_URLS.fallback);

    $('load-status').textContent = 'Decodificando base analítica…';
    state.headers = optimized.schema || metadata.sheets.find(s => s.sheet === 'plan_geral')?.columns || [];
    state.rows = decodeOptimizedRows(optimized);

    const dictText = await fetch(DATA_URLS.dictionary, { cache: 'no-cache' }).then(r => r.text());
    state.dictionary = csvRowsToObjects(parseCSV(dictText)).rows;

    buildFilterControls();
    bindEvents();
    state.initialized = true;
    $('load-status').textContent = `Dashboard carregado com base otimizada (${formatNumber(state.rows.length)} registros)`;
    updateDashboard();
  } catch (error) {
    console.error(error);
    $('load-status').textContent = 'Erro ao carregar dados';
    document.querySelector('.content').insertAdjacentHTML('afterbegin', `<div class="empty"><strong>Não foi possível carregar os dados.</strong><br>${escapeHtml(error.message || error)}<br>Verifique se os arquivos <code>data/metadata.json</code>, <code>data/credito_data_optimized.json.gz</code>, <code>data/credito_data_optimized.json</code> e <code>data/dicionario_variaveis.csv</code> foram enviados ao GitHub Pages. Para testar localmente, rode <code>python -m http.server</code>.</div>`);
  }
}

function buildFilterControls() {
  const container = $('filters-container');
  container.innerHTML = '';
  const filterFields = state.metadata.field_roles.filters;
  filterFields.forEach(field => {
    const values = state.metadata.filters[field] || [];
    const block = document.createElement('div');
    block.className = 'filter-block';
    const options = values.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
    block.innerHTML = `
      <label>${escapeHtml(FIELD_LABELS[field] || field)}
        <select id="filter-${field}" data-filter-field="${field}" multiple size="${Math.min(8, Math.max(3, values.length || 3))}">${options}</select>
      </label>
      <div class="mini-actions">
        <button class="button secondary" data-select-all="${field}">Selecionar todos</button>
        <button class="button secondary" data-clear-one="${field}">Sem restrição</button>
        <small>${formatNumber(values.length)} opções</small>
      </div>
    `;
    container.appendChild(block);
  });
}

function bindEvents() {
  ['metric-select', 'territory-level', 'dimension-select', 'quick-search'].forEach(id => {
    $(id).addEventListener('input', scheduleUpdate);
    $(id).addEventListener('change', scheduleUpdate);
  });
  $('territory-focus').addEventListener('change', scheduleUpdate);

  document.querySelectorAll('[data-filter-field]').forEach(sel => sel.addEventListener('change', scheduleUpdate));

  document.querySelectorAll('[data-select-all]').forEach(btn => {
    btn.addEventListener('click', () => {
      const field = btn.dataset.selectAll;
      const select = $(`filter-${field}`);
      Array.from(select.options).forEach(o => { o.selected = true; });
      scheduleUpdate();
    });
  });
  document.querySelectorAll('[data-clear-one]').forEach(btn => {
    btn.addEventListener('click', () => {
      const field = btn.dataset.clearOne;
      const select = $(`filter-${field}`);
      Array.from(select.options).forEach(o => { o.selected = false; });
      scheduleUpdate();
    });
  });

  $('clear-filters').addEventListener('click', () => {
    document.querySelectorAll('[data-filter-field]').forEach(sel => Array.from(sel.options).forEach(o => { o.selected = false; }));
    $('quick-search').value = '';
    $('territory-focus').value = '__ALL__';
    scheduleUpdate();
  });
  $('select-all-filters').addEventListener('click', () => {
    document.querySelectorAll('[data-filter-field]').forEach(sel => Array.from(sel.options).forEach(o => { o.selected = true; }));
    scheduleUpdate();
  });
  $('export-filtered').addEventListener('click', () => downloadText('dados_filtrados.csv', toCSV(state.filtered, state.headers)));
  const downloadProcessed = $('download-processed');
  if (downloadProcessed) {
    downloadProcessed.addEventListener('click', () => downloadText('base_processada_completa.csv', toCSV(state.rows, state.headers)));
  }
  $('export-analytic-csv').addEventListener('click', () => exportAnalyticCSV());
  $('export-analytic-xls').addEventListener('click', () => exportAnalyticXLS());
}

function scheduleUpdate() {
  if (!state.initialized) return;
  window.clearTimeout(state.updateTimer);
  state.updateTimer = window.setTimeout(updateDashboard, 120);
}

function selectedValues(field) {
  const select = $(`filter-${field}`);
  if (!select) return new Set();
  return new Set(Array.from(select.selectedOptions).map(o => o.value));
}

function selectedAllOrNone(field, set) {
  const total = (state.metadata.filters[field] || []).length;
  return set.size === 0 || set.size === total;
}

function collectActiveFilters() {
  const active = {};
  for (const field of state.metadata.field_roles.filters) {
    const set = selectedValues(field);
    if (!selectedAllOrNone(field, set)) active[field] = set;
  }
  return active;
}

function rowPassesFilters(row) {
  for (const [field, set] of Object.entries(state.activeFilters)) {
    const value = field === 'ano' ? String(Math.trunc(toNumber(row[field]))) : String(row[field] ?? '');
    if (!set.has(value)) return false;
  }
  if (state.quickQuery) {
    const haystackFields = ['cod_imovel', 'uf', 'municipio', 'nm_rgint', 'produto', 'nome_programa', 'modalidade', 'finalidade', 'atividade'];
    const match = haystackFields.some(f => String(row[f] ?? '').toLocaleLowerCase('pt-BR').includes(state.quickQuery));
    if (!match) return false;
  }
  return true;
}

function updateDashboard() {
  state.activeFilters = collectActiveFilters();
  state.quickQuery = $('quick-search').value.trim().toLocaleLowerCase('pt-BR');
  state.filtered = state.rows.filter(rowPassesFilters);
  updateFocusSelector();
  const focusValue = $('territory-focus').value;
  const level = $('territory-level').value;
  state.focusRows = level === 'total' || focusValue === '__ALL__' ? state.filtered : state.filtered.filter(row => String(row[level] ?? '') === focusValue);

  updateCards();
  renderAnnualChart();
  renderTerritoryChart();
  renderCompositionChart();
  renderDimensionChart();
  renderAnalyticTable();
  renderPreviewTable();
  renderDocumentation();
}

function updateFocusSelector() {
  const level = $('territory-level').value;
  const focus = $('territory-focus');
  const previous = focus.value;
  if (level === 'total') {
    focus.innerHTML = '<option value="__ALL__">Total filtrado</option>';
    focus.value = '__ALL__';
    return;
  }
  const values = Array.from(new Set(state.filtered.map(row => String(row[level] ?? '')).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  focus.innerHTML = '<option value="__ALL__">Total filtrado</option>' + values.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
  focus.value = values.includes(previous) ? previous : '__ALL__';
}

function calculateTotals(rows) {
  const cars = new Map();
  const municipalities = new Set();
  let value = 0;
  let contracts = 0;
  rows.forEach(row => {
    value += toNumber(row.vl_parc_credito);
    contracts += toNumber(row.contratos);
    const cod = row.cod_imovel;
    if (cod && !cars.has(cod)) cars.set(cod, toNumber(row.area_ha));
    const mun = row.cod_municipio_ibge || row.municipio;
    if (mun) municipalities.add(mun);
  });
  const area = Array.from(cars.values()).reduce((a, b) => a + b, 0);
  return { value, contracts, cars: cars.size, municipalities: municipalities.size, area, average: contracts ? value / contracts : 0 };
}

function updateCards() {
  const t = calculateTotals(state.filtered);
  $('rows-label').textContent = `${formatNumber(state.filtered.length)} linhas`;
  const level = $('territory-level').value;
  const focusText = $('territory-focus').selectedOptions[0]?.textContent || 'Total filtrado';
  $('scope-label').textContent = level === 'total' || focusText === 'Total filtrado'
    ? 'Indicadores calculados sobre a base filtrada.'
    : `Indicadores da base filtrada; composição destacada para ${TERRITORY_LABELS[level]}: ${focusText}.`;

  const cards = [
    ['Valor total de crédito', formatCurrency(t.value), 'Soma de vl_parc_credito'],
    ['Total de contratos', formatNumber(t.contracts), 'Soma de contratos'],
    ['CARs únicos', formatNumber(t.cars), 'Contagem distinta de cod_imovel'],
    ['Municípios', formatNumber(t.municipalities), 'Contagem distinta de município/IBGE'],
    ['Área total da amostra', `${formatNumber(t.area, 0)} ha`, 'CARs únicos, sem duplicação por operação'],
    ['Valor médio por contrato', formatCurrency(t.average), 'Valor total dividido por contratos']
  ];
  $('cards').innerHTML = cards.map(([label, value, note]) => `
    <article class="card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(note)}</small></article>
  `).join('');
}

function aggregate(rows, keyField, metric = metricField()) {
  const map = new Map();
  rows.forEach(row => {
    const key = keyField === '__total__' ? 'Total' : safeLabel(row[keyField]);
    const item = map.get(key) || { label: key, value: 0, contratos: 0, valor: 0, rows: 0 };
    item.valor += toNumber(row.vl_parc_credito);
    item.contratos += toNumber(row.contratos);
    item.value += toNumber(row[metric]);
    item.rows += 1;
    map.set(key, item);
  });
  return Array.from(map.values()).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'pt-BR'));
}

function aggregateAnalytic(rows) {
  const level = $('territory-level').value;
  const dimension = $('dimension-select').value;
  const totalMetric = rows.reduce((s, r) => s + toNumber(r[metricField()]), 0);
  const map = new Map();
  rows.forEach(row => {
    const territory = level === 'total' ? 'Total da amostra' : safeLabel(row[level]);
    const dim = dimension === '__total__' ? 'Total' : safeLabel(row[dimension]);
    const year = row.ano ? String(Math.trunc(toNumber(row.ano))) : 'Não informado';
    const key = `${territory}\t${dim}\t${year}`;
    const item = map.get(key) || {
      territorio: territory,
      dimensao: dim,
      ano: year,
      vl_parc_credito: 0,
      contratos: 0,
      linhas: 0,
      participacao_total_filtrado: 0,
      valor_medio_contrato: 0
    };
    item.vl_parc_credito += toNumber(row.vl_parc_credito);
    item.contratos += toNumber(row.contratos);
    item.linhas += 1;
    map.set(key, item);
  });
  const out = Array.from(map.values()).map(item => {
    const selectedMetricValue = $('metric-select').value === 'contratos' ? item.contratos : item.vl_parc_credito;
    item.participacao_total_filtrado = totalMetric ? selectedMetricValue / totalMetric : 0;
    item.valor_medio_contrato = item.contratos ? item.vl_parc_credito / item.contratos : 0;
    return item;
  });
  return out.sort((a, b) => {
    const bv = $('metric-select').value === 'contratos' ? b.contratos : b.vl_parc_credito;
    const av = $('metric-select').value === 'contratos' ? a.contratos : a.vl_parc_credito;
    return bv - av || String(a.territorio).localeCompare(String(b.territorio), 'pt-BR');
  });
}

function renderAnnualChart() {
  const map = new Map();
  state.filtered.forEach(row => {
    const year = row.ano ? String(Math.trunc(toNumber(row.ano))) : 'Não informado';
    map.set(year, (map.get(year) || 0) + toNumber(row[metricField()]));
  });
  const data = Array.from(map.entries()).map(([label, value]) => ({ label, value })).sort((a, b) => String(a.label).localeCompare(String(b.label)));
  renderLineChart($('annual-chart'), data, { yLabel: metricLabel(), format: metricFormat });
}

function renderTerritoryChart() {
  const level = $('territory-level').value;
  const field = level === 'total' ? '__total__' : level;
  const data = aggregate(state.filtered, field).slice(0, 20);
  const title = level === 'total' ? 'Total filtrado' : TERRITORY_LABELS[level];
  renderBarChart($('territory-chart'), data, { title, format: metricFormat, onClick: (label) => {
    if (level !== 'total') {
      const focus = $('territory-focus');
      if (Array.from(focus.options).some(o => o.value === label)) {
        focus.value = label;
        scheduleUpdate();
      }
    }
  }});
}

function renderCompositionChart() {
  const dimension = $('dimension-select').value;
  const data = aggregate(state.focusRows, dimension).slice(0, 18);
  const total = data.reduce((s, d) => s + d.value, 0);
  data.forEach(d => { d.note = total ? formatPercent(d.value / total) : '0%'; });
  renderBarChart($('composition-chart'), data, { title: DIMENSION_LABELS[dimension], format: metricFormat, showNote: true });
}

function renderDimensionChart() {
  const dimension = $('dimension-select').value;
  const data = aggregate(state.filtered, dimension).slice(0, 25);
  renderBarChart($('dimension-chart'), data, { title: DIMENSION_LABELS[dimension], format: metricFormat });
}

function renderLineChart(container, data, options = {}) {
  if (!data.length) return renderEmpty(container, 'Sem dados para os filtros selecionados.');
  const width = 920;
  const height = 320;
  const margin = { top: 24, right: 34, bottom: 54, left: 90 };
  const max = Math.max(...data.map(d => d.value), 1);
  const step = data.length > 1 ? (width - margin.left - margin.right) / (data.length - 1) : 0;
  const x = i => margin.left + i * step;
  const y = v => height - margin.bottom - (v / max) * (height - margin.top - margin.bottom);
  const points = data.map((d, i) => `${x(i)},${y(d.value)}`).join(' ');
  const bars = data.length === 1 ? `<circle cx="${x(0)}" cy="${y(data[0].value)}" r="6" fill="var(--accent)" />` : '';
  const xLabels = data.map((d, i) => `<text x="${x(i)}" y="${height - 20}" text-anchor="middle" class="axis-label">${escapeHtml(d.label)}</text>`).join('');
  const pointLabels = data.map((d, i) => `<circle cx="${x(i)}" cy="${y(d.value)}" r="4" fill="var(--accent)"/><text x="${x(i)}" y="${y(d.value) - 10}" text-anchor="middle" class="value-label">${escapeHtml(options.format(d.value))}</text>`).join('');
  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Evolução anual">
    <line x1="${margin.left}" y1="${height - margin.bottom}" x2="${width - margin.right}" y2="${height - margin.bottom}" stroke="#cfc4b8"/>
    <line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${height - margin.bottom}" stroke="#cfc4b8"/>
    <text x="${margin.left}" y="18" class="axis-label">${escapeHtml(options.yLabel || '')}</text>
    <polyline points="${points}" fill="none" stroke="var(--accent)" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>
    ${bars}${pointLabels}${xLabels}
  </svg>`;
}

function renderBarChart(container, data, options = {}) {
  if (!data.length) return renderEmpty(container, 'Sem dados para os filtros selecionados.');
  const width = 980;
  const rowH = 34;
  const margin = { top: 22, right: 190, bottom: 24, left: 270 };
  const height = Math.max(220, margin.top + margin.bottom + data.length * rowH);
  const max = Math.max(...data.map(d => d.value), 1);
  const plotWidth = width - margin.left - margin.right;
  const rows = data.map((d, i) => {
    const y = margin.top + i * rowH;
    const bw = Math.max(1, (d.value / max) * plotWidth);
    const note = options.showNote && d.note ? ` • ${d.note}` : '';
    return `<g class="bar-row" data-label="${escapeHtml(d.label)}" style="cursor:${options.onClick ? 'pointer' : 'default'}">
      <text x="${margin.left - 12}" y="${y + 19}" text-anchor="end" class="bar-label">${escapeHtml(truncate(d.label, 42))}</text>
      <rect x="${margin.left}" y="${y + 6}" width="${bw}" height="18" rx="9" fill="var(--accent)" opacity="0.92"></rect>
      <text x="${margin.left + bw + 8}" y="${y + 20}" class="value-label">${escapeHtml(options.format(d.value))}${escapeHtml(note)}</text>
    </g>`;
  }).join('');
  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(options.title || 'Gráfico de barras')}">
    <line x1="${margin.left}" y1="${height - margin.bottom}" x2="${width - margin.right}" y2="${height - margin.bottom}" stroke="#cfc4b8"/>
    ${rows}
  </svg>`;
  if (options.onClick) {
    container.querySelectorAll('.bar-row').forEach(g => g.addEventListener('click', () => options.onClick(g.dataset.label)));
  }
}

function truncate(text, limit) {
  text = String(text ?? '');
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function renderEmpty(container, message) {
  container.innerHTML = `<div class="empty">${escapeHtml(message)}</div>`;
}

function renderTable(container, rows, columns, maxRows = 500, formatters = {}) {
  if (!rows.length) return renderEmpty(container, 'Sem registros para exibir.');
  const visible = rows.slice(0, maxRows);
  const head = `<thead><tr>${columns.map(c => `<th class="${numericFields.has(c) || ['vl_parc_credito','contratos','participacao_total_filtrado','valor_medio_contrato','linhas'].includes(c) ? 'num' : ''}">${escapeHtml(FIELD_LABELS[c] || c)}</th>`).join('')}</tr></thead>`;
  const body = `<tbody>${visible.map(row => `<tr>${columns.map(c => {
    const formatter = formatters[c];
    const value = formatter ? formatter(row[c], row) : row[c];
    const klass = numericFields.has(c) || ['vl_parc_credito','contratos','participacao_total_filtrado','valor_medio_contrato','linhas'].includes(c) ? 'num' : '';
    return `<td class="${klass}">${escapeHtml(value)}</td>`;
  }).join('')}</tr>`).join('')}</tbody>`;
  container.innerHTML = `<table>${head}${body}</table>`;
}

function renderAnalyticTable() {
  state.analyticRows = aggregateAnalytic(state.filtered);
  const columns = ['territorio', 'dimensao', 'ano', 'vl_parc_credito', 'contratos', 'participacao_total_filtrado', 'valor_medio_contrato', 'linhas'];
  const labels = { territorio: 'Território', dimensao: DIMENSION_LABELS[$('dimension-select').value], ano: 'Ano', linhas: 'Linhas' };
  const container = $('analytic-table');
  const rows = state.analyticRows;
  if (!rows.length) return renderEmpty(container, 'Sem registros para exibir.');
  const displayRows = rows.slice(0, 500);
  const head = `<thead><tr>${columns.map(c => `<th class="${['vl_parc_credito','contratos','participacao_total_filtrado','valor_medio_contrato','linhas'].includes(c) ? 'num' : ''}">${escapeHtml(labels[c] || FIELD_LABELS[c] || c)}</th>`).join('')}</tr></thead>`;
  const body = `<tbody>${displayRows.map(row => `<tr>
    <td>${escapeHtml(row.territorio)}</td>
    <td>${escapeHtml(row.dimensao)}</td>
    <td>${escapeHtml(row.ano)}</td>
    <td class="num">${escapeHtml(formatCurrency(row.vl_parc_credito))}</td>
    <td class="num">${escapeHtml(formatNumber(row.contratos))}</td>
    <td class="num">${escapeHtml(formatPercent(row.participacao_total_filtrado))}</td>
    <td class="num">${escapeHtml(formatCurrency(row.valor_medio_contrato))}</td>
    <td class="num">${escapeHtml(formatNumber(row.linhas))}</td>
  </tr>`).join('')}</tbody>`;
  container.innerHTML = `<table>${head}${body}</table>`;
}

function renderPreviewTable() {
  const columns = ['cod_imovel', 'uf', 'municipio', 'nm_rgint', 'ano', 'finalidade', 'atividade', 'modalidade', 'produto', 'nome_programa', 'vl_parc_credito', 'contratos'];
  renderTable($('preview-table'), state.filtered, columns, 500, {
    vl_parc_credito: v => formatCurrency(toNumber(v)),
    contratos: v => formatNumber(toNumber(v)),
    ano: v => v ? String(Math.trunc(toNumber(v))) : ''
  });
}

function renderDocumentation() {
  const m = state.metadata;
  const sheets = m.sheets.map(s => {
    const split = s.files ? `; ${formatNumber(s.files.length)} arquivos de dados` : '';
    const fmt = s.format ? `; formato: ${escapeHtml(s.format)}` : '';
    const size = s.size_bytes ? `; ${formatNumber(s.size_bytes / 1024 / 1024, 2)} MB` : '';
    return `<li><code>${escapeHtml(s.sheet)}</code>: ${formatNumber(s.rows)} linhas; ${formatNumber(s.columns.length)} colunas${split}${fmt}${size}.</li>`;
  }).join('');
  const filters = m.field_roles.filters.map(f => `<li><code>${escapeHtml(f)}</code> — ${escapeHtml(FIELD_LABELS[f] || f)} (${formatNumber((m.filters[f] || []).length)} opções)</li>`).join('');
  const dict = state.dictionary.map(d => `<tr><td><code>${escapeHtml(d.variavel)}</code></td><td>${escapeHtml(d.descricao)}</td></tr>`).join('');
  const partial = (m.years || []).includes(2026) ? '<p><strong>Nota:</strong> há registros em 2026; o ano pode representar período parcial, conforme a data de extração da base.</p>' : '';
  $('documentation').innerHTML = `
    <div class="doc-grid">
      <div class="doc-box"><h3>Arquivos processados</h3><ul>${sheets}</ul></div>
      <div class="doc-box"><h3>Regras aplicadas</h3><ul>${m.notes.map(n => `<li>${escapeHtml(n)}</li>`).join('')}</ul>${partial}</div>
      <div class="doc-box"><h3>Filtros implementados</h3><ul>${filters}</ul></div>
      <div class="doc-box"><h3>Resumo da base</h3><ul>
        <li>Período: <strong>${m.periodo.min}–${m.periodo.max}</strong></li>
        <li>Valor total: <strong>${formatCurrency(m.totals.valor_credito)}</strong></li>
        <li>Contratos: <strong>${formatNumber(m.totals.contratos)}</strong></li>
        <li>CARs únicos: <strong>${formatNumber(m.totals.cars_unicos)}</strong></li>
        <li>Municípios: <strong>${formatNumber(m.totals.municipios)}</strong></li>
      </ul></div>
    </div>
    <h3 style="margin:1rem 0 .5rem">Dicionário de variáveis</h3>
    <div class="table-wrap"><table><thead><tr><th>Variável</th><th>Descrição</th></tr></thead><tbody>${dict}</tbody></table></div>
  `;
}

function exportAnalyticCSV() {
  const headers = ['territorio', 'dimensao', 'ano', 'vl_parc_credito', 'contratos', 'participacao_total_filtrado', 'valor_medio_contrato', 'linhas'];
  const csv = toCSV(state.analyticRows, headers);
  downloadText('tabela_analitica.csv', csv);
}

function exportAnalyticXLS() {
  const headers = ['Território', DIMENSION_LABELS[$('dimension-select').value], 'Ano', 'Valor de crédito', 'Contratos', 'Participação no total filtrado', 'Valor médio por contrato', 'Linhas'];
  const rows = state.analyticRows.map(r => [r.territorio, r.dimensao, r.ano, r.vl_parc_credito, r.contratos, r.participacao_total_filtrado, r.valor_medio_contrato, r.linhas]);
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><table border="1"><thead><tr>${headers.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(v => `<td>${escapeHtml(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`;
  downloadText('tabela_analitica.xls', html, 'application/vnd.ms-excel;charset=utf-8');
}

loadDashboard();
