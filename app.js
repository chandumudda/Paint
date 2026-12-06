const STORE_KEY = 'coatline-state-v1';
const today = new Date().toISOString().slice(0, 10);
const money = value => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(value) || 0);
const dateLabel = value => value ? new Date(`${value}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

const seedState = () => ({
  projects: [
    { id: 'P-104', name: 'Cedar Heights · Block A', client: 'Cedar Living', site: 'Whitefield, Bengaluru', manager: 'Aarav Kumar', status: 'Active', startDate: '2026-11-03', endDate: '2026-12-22', budget: 480000, progress: 68, labour: ['Ravi Kumar', 'Suresh N.'] },
    { id: 'P-103', name: 'Meridian Office Park', client: 'Meridian Group', site: 'Indiranagar, Bengaluru', manager: 'Aarav Kumar', status: 'Active', startDate: '2026-10-12', endDate: '2026-12-18', budget: 720000, progress: 42, labour: ['Ravi Kumar', 'Manoj P.'] },
    { id: 'P-102', name: 'Palm Grove Villas', client: 'Palm Grove Homes', site: 'Sarjapur Road, Bengaluru', manager: 'Kavya Rao', status: 'Planning', startDate: '2026-12-10', endDate: '2027-02-14', budget: 365000, progress: 8, labour: ['Suresh N.'] },
    { id: 'P-101', name: 'Northstar Clinic', client: 'Northstar Health', site: 'Jayanagar, Bengaluru', manager: 'Aarav Kumar', status: 'Complete', startDate: '2026-08-03', endDate: '2026-10-29', budget: 290000, progress: 100, labour: ['Manoj P.'] }
  ],
  materials: [
    { id: 'M-01', name: 'Interior emulsion · Snowfield', category: 'Paint', unit: '20 L pail', stock: 38, price: 3680, reorder: 12 },
    { id: 'M-02', name: 'Exterior weathercoat · Slate', category: 'Paint', unit: '20 L pail', stock: 11, price: 4250, reorder: 14 },
    { id: 'M-03', name: 'Wall primer · White', category: 'Paint', unit: '20 L pail', stock: 24, price: 2450, reorder: 10 },
    { id: 'M-04', name: 'Roller sleeve · 9 inch', category: 'Tools', unit: 'piece', stock: 46, price: 185, reorder: 15 },
    { id: 'M-05', name: 'Angled sash brush · 2 inch', category: 'Tools', unit: 'piece', stock: 27, price: 145, reorder: 12 },
    { id: 'M-06', name: 'Masking tape · 2 inch', category: 'Consumables', unit: 'roll', stock: 9, price: 92, reorder: 18 },
    { id: 'M-07', name: 'Acrylic wall putty', category: 'Paint', unit: '40 kg bag', stock: 31, price: 790, reorder: 10 }
  ],
  receipts: [],
  requests: [
    { id: 'R-208', projectId: 'P-104', labour: 'Ravi Kumar', date: '2026-12-05', note: 'Need these for the second-floor bedrooms.', status: 'Pending', items: [{ materialId: 'M-01', qty: 6 }, { materialId: 'M-04', qty: 8 }, { materialId: 'M-06', qty: 4 }] },
    { id: 'R-207', projectId: 'P-103', labour: 'Manoj P.', date: '2026-12-04', note: '', status: 'Pending', items: [{ materialId: 'M-02', qty: 5 }, { materialId: 'M-05', qty: 6 }] },
    { id: 'R-206', projectId: 'P-104', labour: 'Suresh N.', date: '2026-12-02', note: '', status: 'Issued', items: [{ materialId: 'M-03', qty: 4 }, { materialId: 'M-07', qty: 8 }] }
  ],
  issuances: [
    { id: 'I-501', projectId: 'P-104', materialId: 'M-01', qty: 8, issuedTo: 'Ravi Kumar', date: '2026-12-03', unitPrice: 3680, requestId: '' },
    { id: 'I-502', projectId: 'P-104', materialId: 'M-04', qty: 10, issuedTo: 'Suresh N.', date: '2026-12-02', unitPrice: 185, requestId: '' },
    { id: 'I-503', projectId: 'P-103', materialId: 'M-03', qty: 6, issuedTo: 'Manoj P.', date: '2026-12-01', unitPrice: 2450, requestId: '' },
    { id: 'I-504', projectId: 'P-101', materialId: 'M-07', qty: 14, issuedTo: 'Manoj P.', date: '2026-10-25', unitPrice: 790, requestId: '' }
  ],
  role: 'Admin'
});

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    if (saved && Array.isArray(saved.projects) && Array.isArray(saved.materials)) return normalizeState(saved);
  } catch (error) { console.warn('Could not load saved Coatline data.', error); }
  return seedState();
}

function normalizeState(saved) {
  const restored = { ...seedState(), ...saved };
  restored.receipts ||= [];
  restored.materials.forEach(item => {
    item.active = item.active !== false;
    item.quantityReceived ??= item.stock;
  });
  return restored;
}

let state = seedState();
let sessionUser = null;
let teamUsers = [];
let teamRoster = [];
let serverRevision = 0;
let syncQueue = Promise.resolve();
let syncBlocked = false;
let currentPage = 'overview';
let projectSearch = '';
let materialSearch = '';
let materialCategory = '';
let materialView = 'active';
let reportFilters = { projectId: '', from: '', to: '', groupBy: 'product-project' };

const roleLabels = { 'Super Admin': 'Super administrator', Admin: 'Administrator', Accountant: 'Accountant', Labour: 'Site labour' };
const allNav = [
  { id: 'overview', label: 'Overview', icon: '⌂', roles: ['Super Admin', 'Admin', 'Accountant', 'Labour'] },
  { id: 'projects', label: 'Projects & sites', icon: '▦', roles: ['Super Admin', 'Admin', 'Accountant', 'Labour'] },
  { id: 'materials', label: 'Materials & stock', icon: '▤', roles: ['Super Admin', 'Admin'] },
  { id: 'requests', label: 'Material requests', icon: '↗', roles: ['Super Admin', 'Admin', 'Labour'] },
  { id: 'reports', label: 'Reports', icon: '▥', roles: ['Super Admin', 'Admin', 'Accountant'] },
  { id: 'team', label: 'Team', icon: '♧', roles: ['Super Admin'] }
];

const $ = selector => document.querySelector(selector);
const projectById = id => state.projects.find(project => project.id === id);
const materialById = id => state.materials.find(material => material.id === id);
const isActiveMaterial = item => item?.active !== false;
const filteredMaterials = () => state.materials.filter(item => (materialView === 'archived' ? !isActiveMaterial(item) : isActiveMaterial(item)) && (!materialCategory || item.category === materialCategory) && [item.name, item.category, item.unit].join(' ').toLowerCase().includes(materialSearch.toLowerCase()));
const requestPending = () => state.requests.filter(request => request.status === 'Pending');
const canManage = () => ['Super Admin', 'Admin'].includes(state.role);

function persist() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
  const snapshot = JSON.parse(JSON.stringify(state));
  syncQueue = syncQueue.then(async () => {
    if (syncBlocked) return;
    const response = await fetch('/api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: serverRevision, state: snapshot })
    });
    if (response.status === 409) {
      syncBlocked = true;
      throw new Error('Workspace data changed in another session. Reload to get the latest copy.');
    }
    if (!response.ok) throw new Error(`Workspace save failed (${response.status}).`);
    const result = await response.json();
    serverRevision = result.revision;
    localStorage.removeItem(STORE_KEY);
  }).catch(error => {
    console.warn('Could not sync Coatline data.', error.message);
    showToast(`${error.message} Your browser backup is retained.`, true);
  });
  return syncQueue;
}

function projectName(id) { return projectById(id)?.name || 'Removed project'; }
function materialName(id) { return materialById(id)?.name || 'Removed material'; }
function projectSpend(id) { return state.issuances.filter(item => item.projectId === id).reduce((sum, item) => sum + item.qty * item.unitPrice, 0); }
function initials(name) { return name.split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase(); }

function renderNav() {
  const nav = allNav.filter(item => item.roles.includes(state.role));
  $('#primary-nav').innerHTML = nav.map(item => `<button class="nav-item ${currentPage === item.id ? 'active' : ''}" type="button" data-page="${item.id}"><span class="nav-icon">${item.icon}</span><span>${item.label}</span>${item.id === 'requests' && requestPending().length && canManage() ? `<span class="nav-count">${requestPending().length}</span>` : ''}</button>`).join('');
}

function render() {
  if (!sessionUser) return;
  state.role = sessionUser.role;
  $('#user-avatar').textContent = initials(sessionUser.name);
  $('#user-name').childNodes[0].textContent = sessionUser.name;
  $('#user-role').textContent = roleLabels[sessionUser.role] || sessionUser.role;
  const activeNav = allNav.find(item => item.id === currentPage);
  $('#page-crumb').textContent = activeNav?.label || 'Overview';
  renderNav();
  const views = { overview: renderOverview, projects: renderProjects, materials: renderMaterials, requests: renderRequests, reports: renderReports, team: renderTeam };
  $('#page-content').innerHTML = (views[currentPage] || renderOverview)();
}

function pageHeading(eyebrow, title, subtitle, action = '') {
  return `<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p class="page-subtitle">${subtitle}</p></div>${action}</div>`;
}

function statCard(label, value, note, accent = '') {
  return `<article class="stat-card"><div class="stat-label">${label}</div><div class="stat-line"><strong class="stat-value">${value}</strong><span class="stat-note">${note}</span></div><div class="stat-accent ${accent}"></div></article>`;
}

function projectRows(projects, dashboard = false) {
  if (!projects.length) return `<div class="empty-state">No projects match this search.</div>`;
  return projects.map(project => `<div class="project-row" ${dashboard ? `data-open-project="${project.id}"` : ''}><div><div class="project-name">${escapeHtml(project.name)}</div><div class="project-meta">${escapeHtml(project.site)} · ${escapeHtml(project.client)}</div></div><div class="progress-wrap"><div class="progress-track"><div class="progress-fill" style="width:${Math.max(0, Math.min(100, project.progress))}%"></div></div><span class="progress-value">${project.progress}%</span></div><div><div class="spend-value">${money(projectSpend(project.id))}</div><div class="project-meta">materials issued</div></div><span class="project-status ${project.status === 'Active' ? 'status-active' : project.status === 'Planning' ? 'status-planning' : 'status-complete'}">${escapeHtml(project.status)}</span></div>`).join('');
}

function requestCards(requests, compact = false) {
  if (!requests.length) return `<div class="empty-state">${state.role === 'Labour' ? 'No requests yet. Request materials when your site needs them.' : 'All caught up. No requests waiting for review.'}</div>`;
  return requests.map(request => {
    const itemText = request.items.map(item => `${item.qty} ${materialById(item.materialId)?.unit || ''} ${materialName(item.materialId)}`).join(' · ');
    if (compact) return `<article class="request-card"><div class="request-top"><span class="request-person">${escapeHtml(request.labour)}</span><span class="request-when">${dateLabel(request.date)}</span></div><div class="request-site">${escapeHtml(projectName(request.projectId))}</div><div class="request-items">${escapeHtml(itemText)}</div><div class="request-actions"><span class="request-count">${request.items.length} item${request.items.length === 1 ? '' : 's'} · ${request.id}</span><button class="review-link" type="button" data-review="${request.id}">Review request →</button></div></article>`;
    return `<article class="request-row"><div class="request-initial">${initials(request.labour)}</div><div class="request-row-main"><div class="request-row-title">${escapeHtml(request.labour)} <span class="muted">requested materials</span></div><div class="request-row-details">${escapeHtml(projectName(request.projectId))} · ${dateLabel(request.date)} · ${request.items.length} line item${request.items.length === 1 ? '' : 's'}${request.note ? ` · ${escapeHtml(request.note)}` : ''}</div></div><div class="request-row-side"><span class="project-status ${request.status === 'Pending' ? 'status-planning' : request.status === 'Issued' ? 'status-active' : 'status-complete'}">${escapeHtml(request.status)}</span>${request.status === 'Pending' && canManage() ? `<button class="button button-secondary button-small" type="button" data-review="${request.id}">Review</button>` : ''}</div></article>`;
  }).join('');
}

function renderOverview() {
  if (state.role === 'Labour') return renderLabourHome();
  const projects = state.projects.filter(project => project.status !== 'Complete').slice(0, 4);
  const issueTotal = state.issuances.reduce((sum, item) => sum + item.qty * item.unitPrice, 0);
  const requests = state.requests.filter(request => state.role === 'Accountant' ? request.status === 'Issued' : request.status === 'Pending').slice(0, 3);
  const cards = `<div class="stats-grid">${statCard('ACTIVE PROJECTS', state.projects.filter(project => project.status === 'Active').length, `${state.projects.length} total`)}${statCard('PENDING REQUESTS', requestPending().length, 'Awaiting review')}${statCard('MATERIALS ISSUED', money(issueTotal), 'Across all sites')}${statCard('LOW STOCK ITEMS', state.materials.filter(item => item.stock <= item.reorder).length, 'Need replenishment')}</div>`;
  const projectsPanel = `<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Active sites</h2><p class="panel-caption">Project progress and issued material value</p></div><button class="button button-text button-small" data-page="projects" type="button">All projects →</button></header><div class="panel-body">${projectRows(projects, true)}</div></section>`;
  const requestsPanel = `<section class="panel"><header class="panel-header"><div><h2 class="panel-title">${state.role === 'Accountant' ? 'Recently issued' : 'Needs your review'}</h2><p class="panel-caption">${state.role === 'Accountant' ? 'Latest material request updates' : 'Labour material requests'}</p></div><button class="button button-text button-small" data-page="requests" type="button">View all →</button></header><div class="panel-body">${requestCards(requests, true)}</div></section>`;
  return `${pageHeading('FIELD OPERATIONS', `Good ${new Date().getHours() < 12 ? 'morning' : 'afternoon'}, ${escapeHtml(sessionUser.name.split(' ')[0])}`, 'Here’s what’s happening across your paint projects today.', state.role === 'Accountant' || state.role === 'Labour' ? '' : `<button class="button button-primary" type="button" data-action="new-project"><span>＋</span> New project</button>`)}${cards}<div class="dashboard-grid">${projectsPanel}${requestsPanel}</div>`;
}

function renderLabourHome() {
  const myProjects = state.projects.filter(project => project.labour.includes(sessionUser.name) && project.status !== 'Complete');
  const myRequests = state.requests.filter(request => request.labour === sessionUser.name).slice().reverse();
  const issued = state.issuances.filter(item => item.issuedTo === sessionUser.name);
  const banner = `<section class="labour-banner"><div><h2>Good ${new Date().getHours() < 12 ? 'morning' : 'day'}, ${escapeHtml(sessionUser.name.split(' ')[0])}</h2><p>${myProjects.length} active sites · ${issued.reduce((total, item) => total + item.qty, 0)} items issued to you</p></div><button class="button button-lime" type="button" data-action="new-request"><span>＋</span> Request materials</button></section>`;
  const sitePanel = `<section class="panel"><header class="panel-header"><div><h2 class="panel-title">My active sites</h2><p class="panel-caption">Projects assigned to you</p></div></header><div class="panel-body">${projectRows(myProjects, true)}</div></section>`;
  const reqPanel = `<section class="panel"><header class="panel-header"><div><h2 class="panel-title">My material requests</h2><p class="panel-caption">Track what you asked for and what was issued</p></div><button class="button button-text button-small" data-page="requests" type="button">View all →</button></header><div class="panel-body">${myRequests.length ? myRequests.slice(0, 4).map(request => `<div class="activity-row"><div><strong>${request.id}</strong> · ${escapeHtml(projectName(request.projectId))}<span style="display:block;margin-top:4px">${request.items.map(item => `${item.qty}× ${escapeHtml(materialName(item.materialId))}`).join(' · ')}</span></div><span class="project-status ${request.status === 'Pending' ? 'status-planning' : request.status === 'Issued' ? 'status-active' : 'status-complete'}">${escapeHtml(request.status)}</span></div>`).join('') : '<div class="empty-state">No requests submitted yet.</div>'}</div></section>`;
  return `${pageHeading('FIELD DESK', 'Your work, at a glance', 'Project assignments and material updates.')}${banner}<div class="dashboard-grid">${sitePanel}${reqPanel}</div>`;
}

function renderProjects() {
  const filtered = state.projects.filter(project => (state.role !== 'Labour' || project.labour.includes(sessionUser.name)) && [project.name, project.client, project.site, project.manager].join(' ').toLowerCase().includes(projectSearch.toLowerCase()));
  const action = state.role === 'Accountant' || state.role === 'Labour' ? '' : `<button class="button button-primary" type="button" data-action="new-project"><span>＋</span> New project</button>`;
  const toolbar = `<div class="section-toolbar"><input class="search-input" id="project-search" type="search" placeholder="Search projects or sites" value="${escapeHtml(projectSearch)}"><select class="filter-select" id="project-status"><option value="">All statuses</option>${['Active', 'Planning', 'Complete'].map(status => `<option>${status}</option>`).join('')}</select></div>`;
  return `${pageHeading('WORKSITES', 'Projects & sites', `${state.projects.length} projects · ${state.projects.filter(project => project.status === 'Active').length} currently active`, action)}<div class="panel"><div class="panel-header"><div><h2 class="panel-title">Project register</h2><p class="panel-caption">Client, site, delivery status and material cost</p></div>${toolbar}</div><div class="table-wrap"><table><thead><tr><th>Project / client</th><th>Site location</th><th>Manager</th><th>Dates</th><th>Material spend</th><th>Progress</th><th>Status</th></tr></thead><tbody>${filtered.length ? filtered.map(project => `<tr><td class="td-main">${escapeHtml(project.name)}<span class="td-sub">${escapeHtml(project.client)} · ${project.id}</span></td><td>${escapeHtml(project.site)}</td><td>${escapeHtml(project.manager)}</td><td>${dateLabel(project.startDate)}<span class="td-sub">to ${dateLabel(project.endDate)}</span></td><td class="td-main">${money(projectSpend(project.id))}</td><td><span class="stock-meter"><span style="width:${project.progress}%"></span></span>${project.progress}%</td><td><span class="project-status ${project.status === 'Active' ? 'status-active' : project.status === 'Planning' ? 'status-planning' : 'status-complete'}">${escapeHtml(project.status)}</span></td></tr>`).join('') : '<tr><td colspan="7" class="table-empty">No matching projects.</td></tr>'}</tbody></table></div></div>`;
}

function renderMaterialRows(items) {
  if (!items.length) return '<tr><td colspan="9" class="table-empty">No matching warehouse items.</td></tr>';
  return items.map(item => {
    const active = isActiveMaterial(item);
    const received = Number(item.quantityReceived ?? item.stock);
    const actions = active
      ? `<button class="button button-secondary button-small" type="button" data-edit-material="${item.id}">Edit</button><button class="button button-secondary button-small" type="button" data-receive-item="${item.id}">Receive</button><button class="button button-secondary button-small" type="button" data-material-history="${item.id}">History</button><button class="button button-secondary button-small" type="button" data-issue-item="${item.id}">Issue</button><button class="button button-danger button-small" type="button" data-archive-material="${item.id}">Archive</button>`
      : `<button class="button button-secondary button-small" type="button" data-restore-material="${item.id}">Restore</button>`;
    return `<tr><td class="td-main">${escapeHtml(item.name)}<span class="td-sub">${escapeHtml(item.id)} · ${escapeHtml(item.unit)}${!active ? ' · Archived' : ''}</span></td><td>${escapeHtml(item.category)}</td><td>${received} ${escapeHtml(item.unit.split(' ').pop())}</td><td class="${item.stock <= item.reorder ? 'low-stock' : ''}"><span class="stock-meter ${item.stock <= item.reorder ? 'low' : ''}"><span style="width:${Math.min(100, item.stock / Math.max(1, item.reorder * 2) * 100)}%"></span></span>${item.stock}</td><td>${money(item.price)}</td><td>${item.reorder}</td><td class="td-main">${money(item.stock * item.price)}</td><td>${dateLabel(item.lastReceivedDate)}</td><td><div class="row-actions">${actions}</div></td></tr>`;
  }).join('');
}

function refreshMaterialTable() {
  const tbody = $('#material-table-body');
  if (tbody) tbody.innerHTML = renderMaterialRows(filteredMaterials());
}

function renderMaterials() {
  const activeItems = state.materials.filter(isActiveMaterial);
  const low = activeItems.filter(item => item.stock <= item.reorder).length;
  const categories = [...new Set(state.materials.map(item => item.category))];
  const toolbar = `<div class="section-toolbar"><input class="search-input" id="material-search" type="search" placeholder="Search inventory" value="${escapeHtml(materialSearch)}"><select class="filter-select" id="material-category"><option value="">All types</option>${categories.map(category => `<option value="${escapeHtml(category)}" ${category === materialCategory ? 'selected' : ''}>${escapeHtml(category)}</option>`).join('')}</select><select class="filter-select" id="material-view" aria-label="Inventory status"><option value="active" ${materialView === 'active' ? 'selected' : ''}>Active items</option><option value="archived" ${materialView === 'archived' ? 'selected' : ''}>Archived items</option></select></div>`;
  const heading = `${activeItems.length} active items · ${low} at or below reorder level`;
  const action = `<button class="button button-primary" type="button" data-action="new-material"><span>＋</span> Add material</button>`;
  return `${pageHeading('WAREHOUSE', 'Materials & stock', heading, action)}<div class="panel"><div class="panel-header"><div><h2 class="panel-title">Warehouse inventory</h2><p class="panel-caption">Received quantity, current balance, unit cost and item status</p></div>${toolbar}</div><div class="table-wrap"><table><thead><tr><th>Material</th><th>Type</th><th>Qty received</th><th>On hand</th><th>Unit price</th><th>Reorder at</th><th>Stock value</th><th>Last received</th><th>Actions</th></tr></thead><tbody id="material-table-body">${renderMaterialRows(filteredMaterials())}</tbody></table></div></div>`;
}

function renderRequests() {
  const requests = state.role === 'Labour' ? state.requests.filter(request => request.labour === sessionUser.name).slice().reverse() : state.requests.slice().reverse();
  const action = state.role === 'Labour' ? `<button class="button button-primary" type="button" data-action="new-request"><span>＋</span> New request</button>` : '';
  return `${pageHeading(state.role === 'Labour' ? 'FIELD DESK' : 'WAREHOUSE WORKFLOW', state.role === 'Labour' ? 'My requests' : 'Material requests', state.role === 'Labour' ? 'Check status and quantities approved for issue.' : `${requestPending().length} requests waiting for your review.`, action)}<div class="request-list">${requestCards(requests)}</div>`;
}

function reportRows() {
  return state.issuances.filter(item => (!reportFilters.projectId || item.projectId === reportFilters.projectId) && (!reportFilters.from || item.date >= reportFilters.from) && (!reportFilters.to || item.date <= reportFilters.to));
}

function renderReports() {
  const rows = reportRows();
  const totalQty = rows.reduce((sum, item) => sum + item.qty, 0);
  const totalSpend = rows.reduce((sum, item) => sum + item.qty * item.unitPrice, 0);
  const projects = new Set(rows.map(item => item.projectId)).size;
  const toolbar = `<div class="reports-toolbar"><select class="filter-select" id="report-group" aria-label="Group report by"><option value="product-project">Product × project</option><option value="product">Product</option><option value="project">Project</option><option value="date">Date</option></select><select class="filter-select" id="report-project"><option value="">All projects</option>${state.projects.map(project => `<option value="${project.id}">${escapeHtml(project.name)}</option>`).join('')}</select><input class="filter-select" id="report-from" type="date" aria-label="From date"><input class="filter-select" id="report-to" type="date" aria-label="To date"><button class="button button-secondary button-small" type="button" data-action="export-report">↓ Export CSV</button></div>`;
  const groups = new Map();
  const groupBy = reportFilters.groupBy;
  rows.forEach(item => {
    const key = groupBy === 'date' ? item.date : groupBy === 'product' ? item.materialId : groupBy === 'project' ? item.projectId : `${item.projectId}|${item.materialId}`;
    const group = groups.get(key) || { projectId: item.projectId, materialId: item.materialId, qty: 0, spend: 0, dates: [], projects: new Set(), materials: new Set() };
    group.qty += item.qty;
    group.spend += item.qty * item.unitPrice;
    group.dates.push(item.date);
    group.projects.add(item.projectId);
    group.materials.add(item.materialId);
    groups.set(key, group);
  });
  const groupLabels = { 'product-project': 'Product × project', product: 'Product', project: 'Project', date: 'Date' };
  const firstHeading = groupBy === 'date' ? 'Issue date' : groupBy === 'project' ? 'Project / site' : 'Product';
  const secondHeading = groupBy === 'project' ? 'Materials' : groupBy === 'date' ? 'Coverage' : 'Project / site';
  const table = [...groups.entries()].sort((a, b) => b[1].spend - a[1].spend).map(([key, group]) => {
    const first = groupBy === 'date' ? dateLabel(key) : groupBy === 'project' ? escapeHtml(projectName(group.projectId)) : `${escapeHtml(materialName(group.materialId))}<span class="td-sub">${escapeHtml(materialById(group.materialId)?.category || '')} · ${escapeHtml(materialById(group.materialId)?.unit || '')}</span>`;
    const second = groupBy === 'product' ? (group.projects.size > 1 ? `${group.projects.size} projects` : escapeHtml(projectName(group.projectId))) : groupBy === 'project' ? `${group.materials.size} product${group.materials.size === 1 ? '' : 's'}` : groupBy === 'date' ? `${group.materials.size} products · ${group.projects.size} projects` : escapeHtml(projectName(group.projectId));
    const unitCost = group.materials.size === 1 ? money(group.spend / group.qty) : '—';
    const lastDate = groupBy === 'date' ? key : group.dates.sort().at(-1);
    return `<tr><td class="td-main">${first}</td><td>${second}</td><td>${group.qty}</td><td>${unitCost}</td><td class="td-main">${money(group.spend)}</td><td>${dateLabel(lastDate)}</td></tr>`;
  }).join('');
  return `${pageHeading('COST CONTROL', 'Materials report', 'Issued material, grouped by product, project or date.', toolbar)}<div class="report-summary"><div class="report-kpi"><label>Material cost</label><strong>${money(totalSpend)}</strong></div><div class="report-kpi"><label>Quantity issued</label><strong>${totalQty} units</strong></div><div class="report-kpi"><label>Projects covered</label><strong>${projects}</strong></div></div><div class="panel"><header class="panel-header"><div><h2 class="panel-title">${groupLabels[groupBy]} breakdown</h2><p class="panel-caption">Aggregated from warehouse issues for the selected period</p></div></header><div class="table-wrap"><table><thead><tr><th>${firstHeading}</th><th>${secondHeading}</th><th>Total qty</th><th>Unit cost</th><th>Material cost</th><th>Last issue</th></tr></thead><tbody>${table || '<tr><td colspan="6" class="table-empty">No issues match this reporting period.</td></tr>'}</tbody></table></div><div class="report-table-footer">${rows.length} issue records · Values use the unit cost recorded when materials were issued.</div></div>`;
}

function renderTeam() {
  const rows = teamUsers.map(member => `<tr><td class="td-main">${escapeHtml(member.name)}${member.demo ? '<span class="td-sub">Demo profile · set a password to enable login</span>' : ''}</td><td>${escapeHtml(member.email)}</td><td>${escapeHtml(member.role)}</td><td><span class="project-status ${member.active ? 'status-active' : 'status-complete'}">${member.active ? 'Active' : 'Inactive'}</span></td><td><div class="row-actions"><button class="button button-secondary button-small" type="button" data-edit-user="${escapeHtml(member.id)}">Edit</button><button class="button button-secondary button-small" type="button" data-toggle-user="${escapeHtml(member.id)}" data-active="${member.active}">${member.active ? 'Deactivate' : 'Restore'}</button></div></td></tr>`).join('');
  const action = `<button class="button button-primary" type="button" data-action="new-user"><span>＋</span> Add user</button>`;
  return `${pageHeading('PEOPLE & ACCESS', 'User management', `${teamUsers.length} accounts · Super Admin controls workspace access`, action)}<div class="panel"><div class="table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="table-empty">No user accounts found.</td></tr>'}</tbody></table></div></div>`;
}

function projectOptions(selected = '') {
  return state.projects.filter(project => project.status !== 'Complete' && (state.role !== 'Labour' || project.labour.includes(sessionUser.name))).map(project => `<option value="${project.id}" ${project.id === selected ? 'selected' : ''}>${escapeHtml(project.name)}</option>`).join('');
}

function materialOptions(selected = '') {
  return state.materials.filter(isActiveMaterial).map(item => `<option value="${item.id}" ${item.id === selected ? 'selected' : ''}>${escapeHtml(item.name)} · ${item.stock} ${escapeHtml(item.unit)}</option>`).join('');
}

function openModal(title, subtitle, body, options = {}) {
  $('#modal-root').innerHTML = `<div class="modal-backdrop" data-close-modal><section class="modal ${options.wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><header class="modal-header"><div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(subtitle)}</p></div><button class="modal-close" type="button" aria-label="Close dialog" data-close-modal>×</button></header><div class="modal-body">${body}</div></section></div>`;
  $('#modal-root .modal').addEventListener('click', event => event.stopPropagation());
  $('#modal-root').querySelectorAll('[data-close-modal]').forEach(element => element.addEventListener('click', closeModal));
  $('#modal-root .modal-close').focus();
}

function closeModal() { $('#modal-root').innerHTML = ''; }

function showToast(message, error = false) {
  const toast = document.createElement('div');
  toast.className = `toast ${error ? 'error' : ''}`;
  toast.textContent = message;
  $('#toast-region').append(toast);
  setTimeout(() => toast.remove(), 3500);
}

function showMaterialForm(materialId = '') {
  if (!canManage()) return;
  const item = materialId ? materialById(materialId) : null;
  if (materialId && (!item || !isActiveMaterial(item))) return showToast('This warehouse item is archived.', true);
  const editing = Boolean(item);
  const categories = [...new Set(['Paint', 'Tools', 'Consumables', 'Other', ...state.materials.map(material => material.category)])];
  const categoryOptions = categories.map(category => `<option value="${escapeHtml(category)}" ${category === item?.category ? 'selected' : ''}>${escapeHtml(category)}</option>`).join('');
  const body = `<form id="material-form"><div class="form-grid"><div class="field full"><label for="material-name">Item name *</label><input id="material-name" name="name" required maxlength="80" value="${escapeHtml(item?.name || '')}" placeholder="e.g. Interior emulsion · Snowfield"></div><div class="field"><label for="material-type">Type *</label><select id="material-type" name="category" required>${categoryOptions}</select></div><div class="field"><label for="material-unit">Unit *</label><input id="material-unit" name="unit" required maxlength="30" value="${escapeHtml(item?.unit || '')}" placeholder="e.g. 20 L pail"></div><div class="field"><label for="material-price">Unit price (₹) *</label><input id="material-price" name="price" type="number" min="0" step="0.01" required value="${item?.price ?? ''}"></div><div class="field"><label for="material-reorder">Reorder level</label><input id="material-reorder" name="reorder" type="number" min="0" step="1" value="${item?.reorder ?? 0}"></div>${editing ? `<div class="field"><label>On-hand quantity</label><input value="${item.stock} ${escapeHtml(item.unit)}" disabled></div><div class="field"><label>Quantity received to date</label><input value="${Number(item.quantityReceived ?? item.stock)} ${escapeHtml(item.unit)}" disabled></div><div class="field full"><span class="form-help">Use Receive stock to add inventory; warehouse issues reduce the on-hand balance.</span></div>` : `<div class="field"><label for="material-quantity">Initial quantity received</label><input id="material-quantity" name="quantityReceived" type="number" min="0" step="1" required value="0"></div><div class="field"><label for="material-date">Date received</label><input id="material-date" name="receivedDate" type="date" value="${today}"></div><div class="field full"><label for="material-supplier">Supplier / reference</label><input id="material-supplier" name="supplier" maxlength="80" placeholder="Optional supplier or invoice reference"></div>`}</div><div class="modal-footer"><button class="button button-secondary" type="button" data-close-modal>Cancel</button><button class="button button-primary" type="submit">${editing ? 'Save changes' : 'Add warehouse item'}</button></div></form>`;
  openModal(editing ? 'Edit warehouse item' : 'Add warehouse item', editing ? 'Update item details and unit price.' : 'Set up the item and record its initial received quantity.', body);
  $('#material-form').addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = data.get('name').trim();
    const duplicate = state.materials.some(material => material.id !== item?.id && isActiveMaterial(material) && material.name.toLowerCase() === name.toLowerCase());
    if (duplicate) return showToast('An active warehouse item already uses that name.', true);
    const price = Number(data.get('price'));
    const reorder = Number(data.get('reorder'));
    if (!Number.isFinite(price) || price < 0 || !Number.isInteger(reorder) || reorder < 0) return showToast('Enter a valid unit price and whole-number reorder level.', true);
    if (editing) {
      Object.assign(item, { name, category: data.get('category'), unit: data.get('unit').trim(), price, reorder });
    } else {
      const nextId = state.materials.reduce((highest, material) => Math.max(highest, Number(material.id.match(/\d+$/)?.[0] || 0)), 0) + 1;
      const quantityReceived = Number(data.get('quantityReceived'));
      if (!Number.isInteger(quantityReceived) || quantityReceived < 0) return showToast('Quantity received must be a whole number of zero or more.', true);
      const receivedDate = data.get('receivedDate') || today;
      const created = { id: `M-${String(nextId).padStart(2, '0')}`, name, category: data.get('category'), unit: data.get('unit').trim(), stock: quantityReceived, quantityReceived, price, reorder, active: true, lastReceivedDate: quantityReceived ? receivedDate : '' };
      state.materials.unshift(created);
      if (quantityReceived) state.receipts.push({ id: `GRN-${Date.now()}`, materialId: created.id, qty: quantityReceived, unitPrice: price, date: receivedDate, supplier: data.get('supplier').trim() });
      materialView = 'active';
      materialCategory = '';
      materialSearch = '';
    }
    persist(); closeModal(); currentPage = 'materials'; render(); showToast(editing ? 'Warehouse item updated.' : 'Warehouse item added.');
  });
}

function receiveMaterialStock(materialId) {
  if (!canManage()) return;
  const item = materialById(materialId);
  if (!item || !isActiveMaterial(item)) return showToast('This warehouse item is archived.', true);
  const body = `<form id="receive-form"><div class="form-grid"><div class="field full"><label>Warehouse item</label><input value="${escapeHtml(item.name)} · ${item.stock} ${escapeHtml(item.unit)} on hand" disabled></div><div class="field"><label for="receive-quantity">Quantity received *</label><input id="receive-quantity" name="qty" type="number" min="1" step="1" required placeholder="Quantity"></div><div class="field"><label for="receive-price">Unit price (₹) *</label><input id="receive-price" name="price" type="number" min="0" step="0.01" required value="${item.price}"></div><div class="field"><label for="receive-date">Received date *</label><input id="receive-date" name="date" type="date" required value="${today}"></div><div class="field"><label for="receive-supplier">Supplier / reference</label><input id="receive-supplier" name="supplier" maxlength="80" placeholder="Optional"></div></div><p class="form-help" style="margin-top:12px">The receipt increases on-hand and lifetime received quantity. Its unit price becomes the cost used for future issues.</p><div class="modal-footer"><button class="button button-secondary" type="button" data-close-modal>Cancel</button><button class="button button-primary" type="submit">Record receipt</button></div></form>`;
  openModal('Receive warehouse stock', 'Record an incoming delivery against this item.', body);
  $('#receive-form').addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const qty = Number(data.get('qty'));
    const price = Number(data.get('price'));
    if (!Number.isInteger(qty) || qty < 1 || !Number.isFinite(price) || price < 0) return showToast('Enter a whole-number quantity and valid unit price.', true);
    item.stock += qty;
    item.quantityReceived = Number(item.quantityReceived ?? 0) + qty;
    item.price = price;
    item.lastReceivedDate = data.get('date');
    state.receipts.push({ id: `GRN-${Date.now()}`, materialId: item.id, qty, unitPrice: price, date: data.get('date'), supplier: data.get('supplier').trim() });
    persist(); closeModal(); render(); showToast(`${qty} ${item.unit} received into warehouse.`);
  });
}

function showReceiptHistory(materialId) {
  if (!canManage()) return;
  const item = materialById(materialId);
  if (!item) return;
  const receipts = state.receipts.filter(receipt => receipt.materialId === item.id).slice().sort((a, b) => b.date.localeCompare(a.date));
  const rows = receipts.map(receipt => `<tr><td>${dateLabel(receipt.date)}</td><td>${receipt.qty} ${escapeHtml(item.unit)}</td><td>${money(receipt.unitPrice)}</td><td>${escapeHtml(receipt.supplier || '—')}</td><td>${escapeHtml(receipt.id)}</td></tr>`).join('');
  const body = `<div class="table-wrap"><table><thead><tr><th>Received</th><th>Quantity</th><th>Unit price</th><th>Supplier / reference</th><th>Receipt</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="table-empty">No receipt entries recorded for this item.</td></tr>'}</tbody></table></div>`;
  openModal('Receipt history', `${item.name} · ${Number(item.quantityReceived ?? item.stock)} received to date`, body, { wide: true });
}

function archiveMaterial(materialId) {
  if (!canManage()) return;
  const item = materialById(materialId);
  if (!item || !isActiveMaterial(item)) return;
  const pendingRequest = state.requests.find(request => request.status === 'Pending' && request.items.some(line => line.materialId === item.id));
  if (pendingRequest) return showToast(`Review or reject request ${pendingRequest.id} before archiving this item.`, true);
  const body = `<p class="form-help">${escapeHtml(item.name)} will leave the active warehouse list and cannot be issued again. Its remaining balance (${item.stock} ${escapeHtml(item.unit)}) stays on record, and past receipts and issues remain in history.</p><div class="modal-footer"><button class="button button-secondary" type="button" data-close-modal>Cancel</button><button class="button button-danger" id="confirm-archive" type="button">Archive item</button></div>`;
  openModal('Archive warehouse item', 'This is a soft delete; historical records are retained.', body);
  $('#confirm-archive').addEventListener('click', () => {
    item.active = false;
    item.archivedAt = today;
    persist(); closeModal(); render(); showToast('Warehouse item archived.');
  });
}

function restoreMaterial(materialId) {
  if (!canManage()) return;
  const item = materialById(materialId);
  if (!item || isActiveMaterial(item)) return;
  item.active = true;
  delete item.archivedAt;
  persist(); render(); showToast('Warehouse item restored to active inventory.');
}

async function refreshTeamUsers() {
  const result = await apiRequest('/api/users');
  teamUsers = result.users;
}

function showUserForm(userId = '') {
  if (sessionUser?.role !== 'Super Admin') return;
  const member = teamUsers.find(user => user.id === userId);
  if (userId && !member) return showToast('User account not found.', true);
  const editing = Boolean(member);
  const roles = Object.keys(roleLabels).map(role => `<option value="${escapeHtml(role)}" ${member?.role === role ? 'selected' : ''}>${escapeHtml(role)}</option>`).join('');
  const body = `<form id="user-form"><div class="form-grid"><div class="field full"><label for="user-name-input">Full name *</label><input id="user-name-input" name="name" required minlength="2" maxlength="80" value="${escapeHtml(member?.name || '')}"></div><div class="field full"><label for="user-email-input">Email *</label><input id="user-email-input" name="email" type="email" autocomplete="off" required maxlength="254" value="${escapeHtml(member?.email || '')}"></div><div class="field"><label for="user-role-input">Role *</label><select id="user-role-input" name="role" required>${roles}</select></div>${editing ? `<div class="field"><label for="user-active-input">Account status</label><select id="user-active-input" name="active"><option value="true" ${member.active ? 'selected' : ''}>Active</option><option value="false" ${!member.active ? 'selected' : ''}>Inactive</option></select></div>` : ''}<div class="field full"><label for="user-password-input">${editing ? 'Set or reset password' : 'Temporary password *'}</label><input id="user-password-input" name="password" type="password" autocomplete="new-password" ${editing ? '' : 'required'} minlength="12" maxlength="128" placeholder="${editing ? 'Leave blank to keep current password' : 'At least 12 characters'}"><span class="form-help">Passwords must contain at least 12 characters.</span></div></div><div class="modal-footer"><button class="button button-secondary" type="button" data-close-modal>Cancel</button><button class="button button-primary" type="submit">${editing ? 'Save user' : 'Create user'}</button></div></form>`;
  openModal(editing ? 'Edit user account' : 'Create user account', editing ? 'Update profile, role, access or reset the password.' : 'Create a workspace login and assign its role.', body);
  $('#user-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const payload = { name: data.get('name').trim(), email: data.get('email').trim(), role: data.get('role') };
    if (editing) payload.active = data.get('active') === 'true';
    if (data.get('password')) payload.password = data.get('password');
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await apiRequest(editing ? `/api/users/${encodeURIComponent(member.id)}` : '/api/users', {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (result.user.id === sessionUser.id) sessionUser = result.user;
      await refreshTeamUsers();
      closeModal(); render(); showToast(editing ? 'User account updated.' : 'User account created.');
    } catch (error) {
      button.disabled = false;
      showToast(error.message, true);
    }
  });
}

async function toggleUserActive(userId, active) {
  try {
    await apiRequest(`/api/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active })
    });
    await refreshTeamUsers();
    render();
    showToast(active ? 'User account restored.' : 'User account deactivated.');
  } catch (error) {
    showToast(error.message, true);
  }
}

function showProjectForm() {
  if (!canManage()) return;
  openModal('Create a project', 'Add a site to your workspace.', `<form id="project-form"><div class="form-grid"><div class="field full"><label for="project-name">Project / site name *</label><input id="project-name" name="name" required maxlength="80" placeholder="e.g. Cedar Heights · Block B"></div><div class="field"><label for="project-client">Client *</label><input id="project-client" name="client" required maxlength="60" placeholder="Client or builder"></div><div class="field"><label for="project-manager">Project manager</label><input id="project-manager" name="manager" value="${escapeHtml(sessionUser.name)}" maxlength="60"></div><div class="field full"><label for="project-location">Site location *</label><input id="project-location" name="site" required maxlength="100" placeholder="Area, city"></div><div class="field"><label for="project-start">Start date *</label><input id="project-start" name="startDate" type="date" required value="${today}"></div><div class="field"><label for="project-end">Target completion</label><input id="project-end" name="endDate" type="date"></div><div class="field"><label for="project-budget">Estimated budget (₹)</label><input id="project-budget" name="budget" type="number" min="0" step="1000" placeholder="0"></div><div class="field"><label for="project-labour">Assigned labour</label><select id="project-labour" name="labour">${teamRoster.map(member => `<option value="${escapeHtml(member.name)}">${escapeHtml(member.name)}</option>`).join('')}</select></div></div><div class="modal-footer"><button class="button button-secondary" type="button" data-close-modal>Cancel</button><button class="button button-primary" type="submit">Create project</button></div></form>`);
  $('#project-form').addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = data.get('name').trim();
    if (state.projects.some(project => project.name.toLowerCase() === name.toLowerCase())) return showToast('A project with that name already exists.', true);
    state.projects.unshift({ id: `P-${105 + state.projects.length}`, name, client: data.get('client').trim(), site: data.get('site').trim(), manager: data.get('manager').trim() || 'Unassigned', status: 'Active', startDate: data.get('startDate'), endDate: data.get('endDate'), budget: Number(data.get('budget')) || 0, progress: 0, labour: [data.get('labour')] });
    persist(); closeModal(); currentPage = 'projects'; render(); showToast('Project created and added to your register.');
  });
}

function showIssueForm(materialId = '') {
  if (!canManage()) return;
  const issueBody = `<form id="issue-form"><div class="form-grid"><div class="field full"><label for="issue-project">Project / site *</label><select id="issue-project" name="projectId" required><option value="">Choose a project</option>${projectOptions()}</select></div><div class="field full"><label for="issue-material">Material *</label><select id="issue-material" name="materialId" required><option value="">Choose material</option>${materialOptions(materialId)}</select><span class="form-help" id="issue-stock-hint">Select a material to check available warehouse stock.</span></div><div class="field"><label for="issue-qty">Quantity *</label><input id="issue-qty" name="qty" type="number" min="1" step="1" required placeholder="Quantity"></div><div class="field"><label for="issue-date">Issue date *</label><input id="issue-date" name="date" type="date" required value="${today}"></div><div class="field full"><label for="issue-labour">Issued to *</label><select id="issue-labour" name="issuedTo" required>${teamRoster.map(member => `<option>${escapeHtml(member.name)}</option>`).join('')}</select></div></div><div class="modal-footer"><button class="button button-secondary" type="button" data-close-modal>Cancel</button><button class="button button-primary" type="submit">Confirm issue</button></div></form>`;
  openModal('Issue materials', 'Record a direct warehouse issue to a project and crew member.', issueBody);
  const materialSelect = $('#issue-material');
  const hint = $('#issue-stock-hint');
  const updateStockHint = () => { const item = materialById(materialSelect.value); hint.textContent = item ? `Available: ${item.stock} ${item.unit} · Unit cost ${money(item.price)}` : 'Select a material to check available warehouse stock.'; };
  materialSelect.addEventListener('change', updateStockHint);
  updateStockHint();
  $('#issue-form').addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const item = materialById(data.get('materialId'));
    const qty = Number(data.get('qty'));
    if (!item || qty < 1) return showToast('Choose a material and enter a valid quantity.', true);
    if (!isActiveMaterial(item)) return showToast('This warehouse item is archived and cannot be issued.', true);
    if (qty > item.stock) return showToast(`Only ${item.stock} ${item.unit} available in the warehouse.`, true);
    if (!issueFromWarehouse({ projectId: data.get('projectId'), materialId: item.id, qty, issuedTo: data.get('issuedTo'), date: data.get('date'), requestId: '' })) return showToast('Unable to issue this warehouse item.', true);
    closeModal(); render(); showToast(`${qty} × ${item.name} issued to ${data.get('issuedTo')}.`);
  });
}

function issueFromWarehouse({ projectId, materialId, qty, issuedTo, date, requestId }) {
  const item = materialById(materialId);
  if (!item || !isActiveMaterial(item) || !Number.isInteger(qty) || qty < 1 || qty > item.stock) return false;
  item.stock -= qty;
  state.issuances.push({ id: `I-${Date.now()}`, projectId, materialId, qty, issuedTo, date, unitPrice: item.price, requestId });
  return true;
}

function showRequestForm() {
  if (state.role !== 'Labour') return;
  const body = `<form id="request-form"><div class="form-grid"><div class="field full"><label for="request-project">Project / site *</label><select id="request-project" name="projectId" required><option value="">Choose your site</option>${projectOptions()}</select></div><div class="field full"><label for="request-note">Note for admin</label><textarea id="request-note" name="note" maxlength="180" placeholder="Optional: where or why the materials are needed"></textarea></div><div class="field full"><label>Materials requested *</label><div class="line-items" id="request-items"></div><button class="button button-secondary button-small add-line" id="add-request-line" type="button">＋ Add material</button></div></div><div class="modal-footer"><button class="button button-secondary" type="button" data-close-modal>Cancel</button><button class="button button-primary" type="submit">Send request</button></div></form>`;
  openModal('Request materials', 'Your admin will review quantities and warehouse availability.', body, { wide: true });
  const addLine = (selected = '') => {
    const row = document.createElement('div');
    row.className = 'line-item';
    row.innerHTML = `<div class="field"><label>Material</label><select name="materialId" required><option value="">Choose material</option>${materialOptions(selected)}</select></div><div class="field"><label>Quantity</label><input name="qty" type="number" min="1" step="1" required placeholder="Qty"></div><button class="remove-line" type="button" aria-label="Remove item">−</button>`;
    row.querySelector('.remove-line').addEventListener('click', () => { if ($('#request-items').children.length > 1) row.remove(); else showToast('A request needs at least one material.', true); });
    $('#request-items').append(row);
  };
  addLine();
  $('#add-request-line').addEventListener('click', () => addLine());
  $('#request-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    const materials = [...form.querySelectorAll('[name="materialId"]')].map((select, index) => ({ materialId: select.value, qty: Number(form.querySelectorAll('[name="qty"]')[index].value) }));
    if (materials.some(item => !item.materialId || item.qty < 1)) return showToast('Complete every material and quantity row.', true);
    const combined = new Map();
    materials.forEach(item => combined.set(item.materialId, (combined.get(item.materialId) || 0) + item.qty));
    state.requests.push({ id: `R-${209 + state.requests.length}`, projectId: form.elements.projectId.value, labour: sessionUser.name, date: today, note: form.elements.note.value.trim(), status: 'Pending', items: [...combined].map(([materialId, qty]) => ({ materialId, qty })) });
    persist(); closeModal(); currentPage = 'requests'; render(); showToast('Request sent to the admin for review.');
  });
}

function reviewRequest(requestId) {
  if (!canManage()) return;
  const request = state.requests.find(item => item.id === requestId);
  if (!request || request.status !== 'Pending') return;
  const body = `<form id="approval-form"><div class="field"><label>Project / site</label><input value="${escapeHtml(projectName(request.projectId))}" disabled></div><div class="field" style="margin-top:12px"><label>Requested by</label><input value="${escapeHtml(request.labour)} · ${dateLabel(request.date)}" disabled></div><div class="approval-heading" style="margin-top:18px"><span>Material</span><span>Requested</span><span>Approve qty</span></div><div id="approval-items">${request.items.map((item, index) => `<div class="approval-item" data-index="${index}"><div><strong>${escapeHtml(materialName(item.materialId))}</strong><small>Available: ${materialById(item.materialId)?.stock ?? 0} ${escapeHtml(materialById(item.materialId)?.unit || '')}</small></div><input value="${item.qty}" disabled aria-label="Requested quantity"><input name="approved-${index}" type="number" min="0" max="${item.qty}" value="${item.qty}" aria-label="Quantity to approve for ${escapeHtml(materialName(item.materialId))}"></div>`).join('')}</div>${request.note ? `<p class="form-help" style="margin-top:12px">Labour note: ${escapeHtml(request.note)}</p>` : ''}<div class="modal-footer" style="justify-content:space-between"><button class="button button-danger" id="reject-request" type="button">Reject request</button><div style="display:flex;gap:8px"><button class="button button-secondary" type="button" data-close-modal>Cancel</button><button class="button button-primary" type="submit">Approve & issue</button></div></div></form>`;
  openModal('Review material request', `${request.id} · edit approved quantities before issuing`, body, { wide: true });
  $('#reject-request').addEventListener('click', () => {
    request.status = 'Rejected'; persist(); closeModal(); render(); showToast(`${request.id} rejected.`);
  });
  $('#approval-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    const approved = request.items.map((item, index) => ({ ...item, approvedQty: Number(form.elements[`approved-${index}`].value) }));
    const invalid = approved.find(item => !Number.isInteger(item.approvedQty) || item.approvedQty < 0 || item.approvedQty > item.qty);
    if (invalid) return showToast('Approved quantities must be whole numbers between zero and requested quantity.', true);
    const archived = approved.filter(item => item.approvedQty > 0 && !isActiveMaterial(materialById(item.materialId)));
    if (archived.length) return showToast(`Restore ${archived.map(item => materialName(item.materialId)).join(', ')} before issuing.`, true);
    const shortages = approved.filter(item => item.approvedQty > (materialById(item.materialId)?.stock ?? 0));
    if (shortages.length) return showToast(`Not enough stock for ${shortages.map(item => materialName(item.materialId)).join(', ')}. Adjust quantities first.`, true);
    approved.forEach(item => { if (item.approvedQty) issueFromWarehouse({ projectId: request.projectId, materialId: item.materialId, qty: item.approvedQty, issuedTo: request.labour, date: today, requestId: request.id }); });
    request.items = approved.map(item => ({ materialId: item.materialId, qty: item.approvedQty }));
    request.status = approved.some(item => item.approvedQty > 0) ? 'Issued' : 'Rejected';
    persist(); closeModal(); render(); showToast(request.status === 'Issued' ? `${request.id} approved. Adjusted quantities issued from warehouse.` : `${request.id} closed with no items issued.`);
  });
}

function exportReport() {
  const rows = reportRows();
  const header = ['Issue ID', 'Date', 'Project', 'Product', 'Category', 'Quantity', 'Unit', 'Unit cost', 'Total cost', 'Issued to'];
  const csvRows = rows.map(item => [item.id, item.date, projectName(item.projectId), materialName(item.materialId), materialById(item.materialId)?.category || '', item.qty, materialById(item.materialId)?.unit || '', item.unitPrice, item.qty * item.unitPrice, item.issuedTo]);
  const csv = [header, ...csvRows].map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = `coatline-materials-report-${today}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast('Materials report exported as CSV.');
}

function applyReportFilters() {
  reportFilters.groupBy = $('#report-group').value;
  reportFilters.projectId = $('#report-project').value;
  reportFilters.from = $('#report-from').value;
  reportFilters.to = $('#report-to').value;
  const saved = reportFilters;
  render();
  $('#report-group').value = saved.groupBy;
  $('#report-project').value = saved.projectId;
  $('#report-from').value = saved.from;
  $('#report-to').value = saved.to;
}

async function apiRequest(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', ...options });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

function renderAuthScreen(setupRequired, errorMessage = '') {
  sessionUser = null;
  $('#app-shell').hidden = true;
  const isSetup = Boolean(setupRequired);
  $('#auth-root').innerHTML = `<main class="auth-screen"><section class="auth-panel"><a class="brand auth-brand" href="#" aria-label="Coatline"><span class="brand-mark">C<span></span></span><span class="brand-name">coatline<small>FIELD OPERATIONS</small></span></a><div class="eyebrow">${isSetup ? 'WORKSPACE SETUP' : 'SECURE WORKSPACE'}</div><h1>${isSetup ? 'Create your Super Admin account' : 'Sign in to Coatline'}</h1><p class="page-subtitle">${isSetup ? 'This first account will manage users and workspace access.' : 'Use the email and password assigned by your workspace administrator.'}</p>${errorMessage ? `<p class="auth-error" role="alert">${escapeHtml(errorMessage)}</p>` : ''}<form id="auth-form" class="auth-form">${isSetup ? `<div class="field"><label for="auth-name">Full name</label><input id="auth-name" name="name" autocomplete="name" required minlength="2" maxlength="80"></div>` : ''}<div class="field"><label for="auth-email">Email</label><input id="auth-email" name="email" type="email" autocomplete="username" required maxlength="254"></div><div class="field"><label for="auth-password">Password</label><input id="auth-password" name="password" type="password" autocomplete="${isSetup ? 'new-password' : 'current-password'}" required minlength="${isSetup ? '12' : '1'}" maxlength="128"></div>${isSetup ? `<div class="field"><label for="auth-confirm">Confirm password</label><input id="auth-confirm" name="confirm" type="password" autocomplete="new-password" required minlength="12" maxlength="128"><span class="form-help">Use at least 12 characters.</span></div>` : ''}<button class="button button-primary auth-submit" type="submit">${isSetup ? 'Create Super Admin account' : 'Sign in'}</button></form></section><div class="auth-foot">Coatline · Field operations</div></main>`;
  $('#auth-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = data.get('password');
    if (isSetup && password !== data.get('confirm')) return renderAuthScreen(true, 'Passwords do not match.');
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const path = isSetup ? '/api/auth/setup' : '/api/auth/login';
      const result = await apiRequest(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: data.get('name'), email: data.get('email'), password }) });
      await enterWorkspace(result.user);
    } catch (error) {
      renderAuthScreen(isSetup, error.message);
    }
  });
}

async function enterWorkspace(user) {
  sessionUser = user;
  state.role = user.role;
  try {
    const result = await apiRequest('/api/state');
    serverRevision = Number(result.revision) || 0;
    if (result.state) {
      state = normalizeState(result.state);
      state.role = user.role;
      localStorage.removeItem(STORE_KEY);
    } else {
      state = loadState();
      state.role = user.role;
      await persist();
    }
    if (user.role === 'Super Admin') {
      const data = await apiRequest('/api/users');
      teamUsers = data.users;
    }
    const roster = await apiRequest('/api/directory/labour');
    teamRoster = roster.users;
    $('#auth-root').innerHTML = '';
    $('#app-shell').hidden = false;
    render();
  } catch (error) {
    renderAuthScreen(false, error.message);
  }
}

async function initializeWorkspace() {
  try {
    const status = await apiRequest('/api/auth/session');
    if (!status.authenticated) return renderAuthScreen(status.setupRequired);
    await enterWorkspace(status.user);
  } catch (error) {
    renderAuthScreen(false, `Workspace server unavailable: ${error.message}`);
  }
}

async function logout() {
  try { await apiRequest('/api/auth/logout', { method: 'POST' }); }
  catch (error) { console.warn('Server sign out failed.', error.message); }
  localStorage.removeItem(STORE_KEY);
  teamUsers = [];
  teamRoster = [];
  currentPage = 'overview';
  renderAuthScreen(false);
}

document.addEventListener('click', event => {
  const pageButton = event.target.closest('[data-page]');
  if (pageButton) { currentPage = pageButton.dataset.page; render(); return; }
  const actionButton = event.target.closest('[data-action]');
  if (actionButton) {
    const actions = { 'new-project': showProjectForm, 'new-material': () => showMaterialForm(), 'new-user': () => showUserForm(), 'issue-material': () => showIssueForm(), 'new-request': showRequestForm, 'export-report': exportReport, logout, notifications: () => showToast(`${requestPending().length} material request${requestPending().length === 1 ? '' : 's'} need review.`), help: () => showToast('Contact your workspace administrator for support.') };
    actions[actionButton.dataset.action]?.(); return;
  }
  const editMaterial = event.target.closest('[data-edit-material]');
  if (editMaterial) { showMaterialForm(editMaterial.dataset.editMaterial); return; }
  const receiveItem = event.target.closest('[data-receive-item]');
  if (receiveItem) { receiveMaterialStock(receiveItem.dataset.receiveItem); return; }
  const receiptHistory = event.target.closest('[data-material-history]');
  if (receiptHistory) { showReceiptHistory(receiptHistory.dataset.materialHistory); return; }
  const editUser = event.target.closest('[data-edit-user]');
  if (editUser) { showUserForm(editUser.dataset.editUser); return; }
  const toggleUser = event.target.closest('[data-toggle-user]');
  if (toggleUser) { toggleUserActive(toggleUser.dataset.toggleUser, toggleUser.dataset.active !== 'true'); return; }
  const archiveItem = event.target.closest('[data-archive-material]');
  if (archiveItem) { archiveMaterial(archiveItem.dataset.archiveMaterial); return; }
  const restoreItem = event.target.closest('[data-restore-material]');
  if (restoreItem) { restoreMaterial(restoreItem.dataset.restoreMaterial); return; }
  const review = event.target.closest('[data-review]');
  if (review) { reviewRequest(review.dataset.review); return; }
  const issue = event.target.closest('[data-issue-item]');
  if (issue) { showIssueForm(issue.dataset.issueItem); return; }
  const backdrop = event.target.closest('[data-close-modal]');
  if (backdrop) { closeModal(); return; }
  const project = event.target.closest('[data-open-project]');
  if (project) { currentPage = 'projects'; render(); $('#project-search').value = projectById(project.dataset.openProject)?.name || ''; projectSearch = $('#project-search').value; render(); }
});

document.addEventListener('change', event => {
  if (event.target.id === 'project-status') {
    const status = event.target.value;
    const rows = [...state.projects].filter(project => (state.role !== 'Labour' || project.labour.includes(sessionUser.name)) && [project.name, project.client, project.site, project.manager].join(' ').toLowerCase().includes(projectSearch.toLowerCase()) && (!status || project.status === status));
    const tbody = $('#page-content tbody');
    if (tbody) tbody.innerHTML = rows.length ? rows.map(project => `<tr><td class="td-main">${escapeHtml(project.name)}<span class="td-sub">${escapeHtml(project.client)} · ${project.id}</span></td><td>${escapeHtml(project.site)}</td><td>${escapeHtml(project.manager)}</td><td>${dateLabel(project.startDate)}<span class="td-sub">to ${dateLabel(project.endDate)}</span></td><td class="td-main">${money(projectSpend(project.id))}</td><td><span class="stock-meter"><span style="width:${project.progress}%"></span></span>${project.progress}%</td><td><span class="project-status ${project.status === 'Active' ? 'status-active' : project.status === 'Planning' ? 'status-planning' : 'status-complete'}">${escapeHtml(project.status)}</span></td></tr>`).join('') : '<tr><td colspan="7" class="table-empty">No matching projects.</td></tr>';
  }
  if (['material-category', 'material-view'].includes(event.target.id)) {
    materialCategory = $('#material-category').value;
    materialView = $('#material-view').value;
    render();
  }
  if (['report-group', 'report-project', 'report-from', 'report-to'].includes(event.target.id)) applyReportFilters();
});

document.addEventListener('input', event => {
  if (event.target.id === 'project-search') {
    projectSearch = event.target.value;
    const status = $('#project-status')?.value || '';
    const rows = state.projects.filter(project => (state.role !== 'Labour' || project.labour.includes(sessionUser.name)) && [project.name, project.client, project.site, project.manager].join(' ').toLowerCase().includes(projectSearch.toLowerCase()) && (!status || project.status === status));
    const tbody = $('#page-content tbody');
    if (tbody) tbody.innerHTML = rows.length ? rows.map(project => `<tr><td class="td-main">${escapeHtml(project.name)}<span class="td-sub">${escapeHtml(project.client)} · ${project.id}</span></td><td>${escapeHtml(project.site)}</td><td>${escapeHtml(project.manager)}</td><td>${dateLabel(project.startDate)}<span class="td-sub">to ${dateLabel(project.endDate)}</span></td><td class="td-main">${money(projectSpend(project.id))}</td><td><span class="stock-meter"><span style="width:${project.progress}%"></span></span>${project.progress}%</td><td><span class="project-status ${project.status === 'Active' ? 'status-active' : project.status === 'Planning' ? 'status-planning' : 'status-complete'}">${escapeHtml(project.status)}</span></td></tr>`).join('') : '<tr><td colspan="7" class="table-empty">No matching projects.</td></tr>';
  }
  if (event.target.id === 'material-search') {
    materialSearch = event.target.value;
    refreshMaterialTable();
  }
});

$('#page-content').innerHTML = '<div class="empty-state">Connecting to your shared workspace…</div>';
initializeWorkspace();