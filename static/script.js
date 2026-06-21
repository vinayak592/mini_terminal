
// ─── Shared colour maps ────────────────────────────────────────────────────────
const CPG_NODE_COLOR = {
    ast:      '#9b59b6',
    cfg:      '#27ae60',
    variable: '#f1c40f',
    constant: '#e67e22',
    operator: '#8e44ad',
    function: '#e91e8c'
};
const CPG_EDGE_COLOR = {
    ast: '#3498db',
    cfg: '#2ecc71',
    dfg: '#e74c3c'
};

// ─── 3-D state ─────────────────────────────────────────────────────────────────
let _cpgCache    = null;   // CPG data from last analysis
let _3dBuilt     = false;  // scene already initialised for this dataset?
let _3dAnimId    = null;   // rAF handle
let _3dRenderer  = null;   // THREE.WebGLRenderer (so we can dispose)
let _3dResizeObserver = null; // ResizeObserver for 3D container
let _astCy       = null;   // Cytoscape instance for the AST tab
let _dfgCy       = null;   // Cytoscape instance for the DFG tab
let _cpgCy       = null;   // Cytoscape instance for the CPG 2-D tab
let _cfgSource   = '';     // Mermaid source from the last analysis

function _fitCytoscapeGraph(cy, padding = 36) {
    if (!cy) return;
    requestAnimationFrame(() => {
        cy.resize();
        if (cy.nodes().length) {
            cy.fit(cy.elements(), padding);
            cy.center();
        }
    });
}

function _layoutAstGraph() {
    if (!_astCy) return;
    requestAnimationFrame(() => {
        _astCy.resize();
        _astCy.layout({
            name: 'breadthfirst',
            directed: true,
            padding: 90,
            spacingFactor: 2.05,
            avoidOverlap: true,
            nodeDimensionsIncludeLabels: true,
            animate: false
        }).run();
        _fitCytoscapeGraph(_astCy, 64);
    });
}

async function _renderMermaidCfg(source) {
    const cfgDiv = document.getElementById('cfgGraph');
    _cfgSource = source || '';
    cfgDiv.removeAttribute('data-processed');

    if (!_cfgSource.trim()) {
        cfgDiv.innerHTML = '<div class="graph-empty-state">No control-flow graph generated for this program</div>';
        return;
    }

    if (!window.mermaid) {
        cfgDiv.textContent = _cfgSource;
        setTimeout(() => _renderMermaidCfg(_cfgSource), 120);
        return;
    }

    try {
        const renderId = `cfg-svg-${Date.now()}`;
        const { svg, bindFunctions } = await window.mermaid.render(renderId, _cfgSource);
        cfgDiv.innerHTML = svg;
        if (bindFunctions) bindFunctions(cfgDiv);

        // Make the Mermaid SVG scale to fit the container both width and height
        const svgEl = cfgDiv.querySelector('svg');
        if (svgEl) {
            try {
                // Ensure the svg has a viewBox so it can scale responsively
                let vb = svgEl.getAttribute('viewBox');
                if (!vb) {
                    const w = svgEl.getAttribute('width') || svgEl.clientWidth || cfgDiv.clientWidth || 1200;
                    const h = svgEl.getAttribute('height') || svgEl.clientHeight || cfgDiv.clientHeight || 720;
                    svgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
                }
                svgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');
                // Fit to container width and not overflow vertically
                svgEl.style.width = '100%';
                svgEl.style.height = 'auto';
                const containerH = cfgDiv.clientHeight || 720;
                svgEl.style.maxHeight = containerH + 'px';
                svgEl.style.display = 'block';
                cfgDiv.scrollTop = 0;
            } catch (e) {
                // ignore scaling errors
            }
        }
    } catch (e) {
        console.warn('Mermaid render error:', e);
        cfgDiv.innerHTML = '<div class="graph-error-state">Unable to render CFG. Check the generated Mermaid syntax in the console.</div>';
    }
}

function _refitVisibleGraphs() {
    _layoutAstGraph();
    _fitCytoscapeGraph(_dfgCy);
    _fitCytoscapeGraph(_cpgCy, 48);
    if (_cfgSource) {
        _renderMermaidCfg(_cfgSource);
    }
}

// =============================================================================
// ANALYZE
// =============================================================================
async function analyzeCode() {

    const code = document.getElementById('code').value;
    const response = await fetch('/analyze', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ code })
    });
    const data = await response.json();

    document.getElementById('syntaxResult').innerHTML = data.syntax;
    document.getElementById('syntaxResult').classList.remove('hidden');

    // ── Token table ───────────────────────────────────────────────────────────
    const tokenBody = document.querySelector('#tokenTable tbody');
    tokenBody.innerHTML = '';
    data.tokens.forEach(t => {
        tokenBody.innerHTML += `<tr><td>${t.line}</td><td>${t.lexeme}</td>
            <td>${t.token_type}</td><td>${t.category}</td></tr>`;
    });

    // ── Symbol table ──────────────────────────────────────────────────────────
    const symBody = document.querySelector('#symbolTable tbody');
    symBody.innerHTML = '';
    data.symbols.forEach(s => {
        symBody.innerHTML += `<tr><td>${s.identifier}</td>
            <td>${s.datatype}</td><td>${s.line}</td></tr>`;
    });

    // ── AST ───────────────────────────────────────────────────────────────────
    renderTreantAST(data.ast);

    // ── CFG (Mermaid) ─────────────────────────────────────────────────────────
    _renderMermaidCfg(data.cfg);

    // ── DFG (Cytoscape) ───────────────────────────────────────────────────────
    const dfgEl = document.getElementById('dfgGraph');
    dfgEl.innerHTML = '';
    dfgEl.style.height = '';
    if (_dfgCy) {
        _dfgCy.destroy();
        _dfgCy = null;
    }
    if (data.dfg && data.dfg.nodes && data.dfg.nodes.length > 0) {
        _dfgCy = cytoscape({
            container: dfgEl,
            elements: [
                ...data.dfg.nodes.map(n => ({ data: { id: n.id, label: n.label, type: n.type } })),
                ...data.dfg.edges.map(e => ({ data: { source: e.source, target: e.target } }))
            ],
            style: [
                { selector: 'node', style: {
                    label: 'data(label)',
                    'text-valign': 'center',
                    'text-halign': 'center',
                    color: '#f8fafc',
                    'font-family': 'Inter, sans-serif',
                    'font-size': '10px',
                    'font-weight': '600',
                    width: '56px',
                    height: '56px',
                    'border-width': 1.5,
                    'border-color': 'rgba(255,255,255,0.15)',
                    'shadow-blur': 10,
                    'shadow-color': '#6366f1',
                    'shadow-opacity': 0.3
                }},
                { selector: 'node[type="variable"]', style: { 'background-color': '#f1c40f', shape: 'ellipse', 'border-color': 'rgba(241, 196, 15, 0.4)', 'shadow-color': '#f1c40f' } },
                { selector: 'node[type="constant"]', style: { 'background-color': '#e67e22', shape: 'ellipse', 'border-color': 'rgba(230, 126, 34, 0.4)', 'shadow-color': '#e67e22' } },
                { selector: 'node[type="operator"]', style: { 'background-color': '#9b59b6', shape: 'circle', 'border-color': 'rgba(155, 89, 182, 0.4)', 'shadow-color': '#9b59b6' } },
                { selector: 'node[type="function"]',  style: { 'background-color': '#9b59b6', shape: 'circle', 'border-color': 'rgba(155, 89, 182, 0.4)', 'shadow-color': '#9b59b6' } },
                { selector: 'edge', style: {
                    width: 2.5,
                    'line-color': '#6366f1',
                    'target-arrow-color': '#6366f1',
                    'target-arrow-shape': 'triangle',
                    'curve-style': 'bezier',
                    'arrow-scale': 1.2,
                    'opacity': 0.8
                } }
            ],
            layout: { name: 'breadthfirst', directed: true, padding: 10 }
        });
        _dfgCy.ready(() => _fitCytoscapeGraph(_dfgCy));
    } else {
        dfgEl.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:rgba(100,116,139,0.6);font-family:Inter,sans-serif;font-size:13px;font-style:italic;">No data flow edges detected in this program</div>';
    }

    // ── Cyclomatic Complexity ─────────────────────────────────────────────────
    if (data.complexity !== undefined) {
        const comp = data.complexity;
        const valEl = document.getElementById('complexityValue');
        const rateEl = document.getElementById('complexityRating');
        valEl.textContent = comp;
        if (comp <= 3) {
            rateEl.textContent = 'Simple / Stable';
            rateEl.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full mt-1 bg-emerald-950/40 text-emerald-400 border border-emerald-500/30';
        } else if (comp <= 7) {
            rateEl.textContent = 'Moderate Complexity';
            rateEl.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full mt-1 bg-amber-950/40 text-amber-400 border border-amber-500/30';
        } else {
            rateEl.textContent = 'High Complexity / Risk';
            rateEl.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full mt-1 bg-rose-950/40 text-rose-400 border border-rose-500/30';
        }
    }

    // ── TAC ───────────────────────────────────────────────────────────────────
    document.getElementById('tacOutput').textContent =
        (data.tac && data.tac.length) ? data.tac.join('\n') : '(No TAC generated)';

    // ── DAG ───────────────────────────────────────────────────────────────────
    document.getElementById('dagOutput').textContent =
        (data.optimized_tac && data.optimized_tac.length)
            ? data.optimized_tac.join('\n') : '(No optimized TAC generated)';

    // ── Quadruples ────────────────────────────────────────────────────────────
    const qBody = document.querySelector('#quadruplesTable tbody');
    qBody.innerHTML = '';
    (data.quadruples || []).forEach(q => {
        qBody.innerHTML += `<tr><td>${q.op}</td><td>${q.arg1}</td>
            <td>${q.arg2}</td><td>${q.result}</td></tr>`;
    });

    // ── CPG — 2-D Cytoscape ───────────────────────────────────────────────────
    const cpgEl = document.getElementById('cpgGraph');
    cpgEl.innerHTML = '';
    cpgEl.style.height = '';
    if (_cpgCy) {
        _cpgCy.destroy();
        _cpgCy = null;
    }

    if (data.cpg && data.cpg.nodes && data.cpg.nodes.length > 0) {

        // Cache for lazy 3-D init
        _cpgCache = data.cpg;
        _3dBuilt  = false;

        // Tear down any previous 3-D scene
        _teardown3D();

        const elements = [
            ...data.cpg.nodes.map(n => ({
                data: { id: n.id, label: n.label, cpg_type: n.cpg_type,
                        bg: CPG_NODE_COLOR[n.cpg_type] || '#aaa' }
            })),
            ...data.cpg.edges.map(e => ({
                data: { source: e.source, target: e.target,
                        edge_type: e.edge_type,
                        lc: CPG_EDGE_COLOR[e.edge_type] || '#aaa' }
            }))
        ];

        _cpgCy = cytoscape({
            container: cpgEl,
            elements,
            style: [
                { selector: 'node', style: {
                    label: 'data(label)',
                    'background-color': 'data(bg)',
                    'text-valign': 'center',
                    'text-halign': 'center',
                    color: '#f8fafc',
                    'font-family': 'Inter, sans-serif',
                    'font-size': '10px',
                    'font-weight': '600',
                    width: '64px',
                    height: '64px',
                    shape: 'ellipse',
                    'text-wrap': 'wrap',
                    'text-max-width': '58px',
                    'border-width': 1.5,
                    'border-color': 'rgba(255,255,255,0.15)',
                    'shadow-blur': 12,
                    'shadow-color': 'data(bg)',
                    'shadow-opacity': 0.35,
                    'shadow-offset-x': 0,
                    'shadow-offset-y': 0
                }},
                { selector: 'node[cpg_type="cfg"]', style: {
                    shape: 'round-rectangle',
                    width: '130px',
                    height: '46px',
                    'text-max-width': '120px',
                    'font-size': '10.5px',
                    'font-weight': 'bold',
                    'border-color': 'rgba(39, 174, 96, 0.4)'
                }},
                { selector: 'node[cpg_type="ast"]', style: {
                    shape: 'round-rectangle',
                    width: '130px',
                    height: '46px',
                    'text-max-width': '120px',
                    'font-size': '10.5px',
                    'border-color': 'rgba(155, 89, 182, 0.4)'
                }},
                { selector: 'node[cpg_type="variable"], node[cpg_type="constant"]', style: {
                    color: '#ffffff',
                    'font-weight': 'bold'
                }},
                { selector: 'edge', style: {
                    width: 2.5,
                    'line-color': 'data(lc)',
                    'target-arrow-color': 'data(lc)',
                    'target-arrow-shape': 'triangle',
                    'curve-style': 'bezier',
                    'arrow-scale': 1.2,
                    'opacity': 0.85
                }}
            ],
            layout: {
                name: 'cose', directed: true, padding: 30,
                nodeRepulsion: () => 80000, idealEdgeLength: () => 150,
                animate: false, randomize: true, componentSpacing: 100,
                nodeOverlap: 10, refresh: 20, fit: true
            }
        });
        _cpgCy.ready(() => _fitCytoscapeGraph(_cpgCy, 48));

        // Make sure 2-D tab is active
        switchCpgView('2d');
    } else {
        cpgEl.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:rgba(100,116,139,0.6);font-family:Inter,sans-serif;font-size:13px;font-style:italic;">No CPG data — parse error or empty program</div>';
    }
}


// =============================================================================
// CPG TAB SWITCHER
// =============================================================================

function switchCpgView(view) {
    const btn2d   = document.getElementById('btnCpg2d');
    const btn3d   = document.getElementById('btnCpg3d');
    const graph2d = document.getElementById('cpgGraph');
    const graph3d = document.getElementById('cpgGraph3d');

    if (view === '2d') {
        btn2d.classList.add('active');
        btn3d.classList.remove('active');
        graph2d.style.display = 'block';
        graph3d.style.display = 'none';

    } else {
        btn3d.classList.add('active');
        btn2d.classList.remove('active');
        graph2d.style.display = 'none';
        graph3d.style.display = 'block';   // make visible FIRST

        // Build Three.js scene AFTER browser has computed layout (1 rAF tick)
        requestAnimationFrame(() => {
            if (!_3dBuilt && _cpgCache) {
                _build3D(_cpgCache, graph3d);
                _3dBuilt = true;
            }
        });
    }
}


// =============================================================================
// THREE.JS 3-D CPG
// =============================================================================

/** Tear down any existing Three.js scene */
function _teardown3D() {
    if (_3dAnimId)   { cancelAnimationFrame(_3dAnimId); _3dAnimId   = null; }
    if (_3dRenderer) { _3dRenderer.dispose();            _3dRenderer = null; }
    if (_3dResizeObserver) { _3dResizeObserver.disconnect(); _3dResizeObserver = null; }
    const el = document.getElementById('cpgGraph3d');
    if (el) el.innerHTML = '';
    _3dBuilt = false;
}

/**
 * Make a canvas-texture Sprite label (always faces camera = 360° visible).
 * @param {string} text  - node label (may contain \n)
 * @param {string} hex   - node colour in hex, e.g. '#27ae60'
 */
function _makeLabel(text, hex) {
    const CW = 320, CH = 80;
    const canvas = document.createElement('canvas');
    canvas.width = CW; canvas.height = CH;
    const ctx = canvas.getContext('2d');

    // Dark pill background
    ctx.clearRect(0, 0, CW, CH);
    ctx.fillStyle = 'rgba(6,6,22,0.88)';
    ctx.beginPath();
    ctx.roundRect(2, 2, CW - 4, CH - 4, 10);
    ctx.fill();

    // Coloured border
    ctx.strokeStyle = hex;
    ctx.lineWidth   = 3;
    ctx.stroke();

    // Text
    const lines = (text || '').replace(/\\n/g, '\n').split('\n')
                               .map(l => l.trim()).filter(Boolean);
    const fs   = lines.length > 1 ? 18 : 21;
    const lh   = fs + 5;
    ctx.font         = `bold ${fs}px Arial, sans-serif`;
    ctx.fillStyle    = '#ffffff';
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';

    const startY = CH / 2 - ((lines.length - 1) * lh) / 2;
    lines.forEach((line, i) => {
        const clipped = line.length > 26 ? line.slice(0, 24) + '…' : line;
        ctx.fillText(clipped, CW / 2, startY + i * lh);
    });

    const tex    = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false })
    );
    // world-space size: 78 wide × 20 tall (adjust if you want bigger labels)
    sprite.scale.set(78, 20, 1);
    return sprite;
}

/**
 * Build the Three.js 3-D CPG scene.
 * Called AFTER the container is visible so clientWidth/Height are real.
 */
function _build3D(cpgData, container) {
    const W = container.clientWidth  || 900;
    const H = container.clientHeight || 620;

    // ── Scene ─────────────────────────────────────────────────────────────────
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x06060f); // Sleek dark space
    scene.fog        = new THREE.FogExp2(0x06060f, 0.0012);

    // ── Camera ────────────────────────────────────────────────────────────────
    const camera = new THREE.PerspectiveCamera(50, W / H, 1, 6000);
    camera.position.set(0, 150, 450);

    // ── Renderer ──────────────────────────────────────────────────────────────
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setSize(W, H);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(renderer.domElement);
    _3dRenderer = renderer;

    // ── Lights ────────────────────────────────────────────────────────────────
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const sun = new THREE.DirectionalLight(0xa5b4fc, 1.2);
    sun.position.set(300, 400, 200);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xfdba74, 0.45);
    fill.position.set(-300, -200, -300);
    scene.add(fill);

    // ── OrbitControls ─────────────────────────────────────────────────────────
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping   = true;
    controls.dampingFactor   = 0.06;
    controls.rotateSpeed     = 0.8;
    controls.zoomSpeed       = 1.1;
    controls.autoRotate      = true;
    controls.autoRotateSpeed = 0.6;
    controls.minDistance     = 50;
    controls.maxDistance     = 1500;

    // ── Node & Edge Data Setup ────────────────────────────────────────────────
    const nodes = cpgData.nodes.map((n, i) => {
        const rad = n.cpg_type === 'cfg' ? 12 : n.cpg_type === 'ast' ? 9 : 6.5;
        const hexCol = CPG_NODE_COLOR[n.cpg_type] || '#888888';
        return {
            id: n.id,
            label: n.label,
            cpg_type: n.cpg_type,
            rad: rad,
            hexCol: hexCol,
            pos: new THREE.Vector3(
                (Math.random() - 0.5) * 150,
                (Math.random() - 0.5) * 150,
                (Math.random() - 0.5) * 150
            ),
            vel: new THREE.Vector3(),
            acc: new THREE.Vector3(),
            mesh: null,
            ring: null,
            sprite: null
        };
    });

    const nodeMap = {};
    nodes.forEach(n => { nodeMap[n.id] = n; });

    const edges = cpgData.edges.map(e => {
        const srcNode = nodeMap[e.source];
        const tgtNode = nodeMap[e.target];
        const hexEdge = CPG_EDGE_COLOR[e.edge_type] || '#888888';
        return {
            source: srcNode,
            target: tgtNode,
            edge_type: e.edge_type,
            hexEdge: hexEdge,
            line: null,
            cone: null,
            particleMesh: null,
            particleProgress: Math.random()
        };
    }).filter(e => e.source && e.target);

    // ── Physics Parameters ────────────────────────────────────────────────────
    const repulsionStrength = 4000;
    const springStrength = 0.015;
    const springLength = 70;
    const gravityStrength = 0.025;
    const damping = 0.82;
    let isSleeping = false;

    function stepPhysics() {
        if (isSleeping) return;

        // Reset forces
        nodes.forEach(n => {
            n.acc.set(0, 0, 0);
            // Weak gravity pulling to center
            n.acc.addScaledVector(n.pos, -gravityStrength);
        });

        // Repulsion between all node pairs
        for (let i = 0; i < nodes.length; i++) {
            const n1 = nodes[i];
            for (let j = i + 1; j < nodes.length; j++) {
                const n2 = nodes[j];
                const dir = new THREE.Vector3().subVectors(n1.pos, n2.pos);
                const distSq = dir.lengthSq() + 0.1;
                const dist = Math.sqrt(distSq);
                if (dist < 400) {
                    const force = repulsionStrength / distSq;
                    dir.normalize();
                    n1.acc.addScaledVector(dir, force);
                    n2.acc.addScaledVector(dir, -force);
                }
            }
        }

        // Spring attraction along edges
        edges.forEach(e => {
            const dir = new THREE.Vector3().subVectors(e.target.pos, e.source.pos);
            const dist = dir.length();
            if (dist > 0.01) {
                const force = springStrength * (dist - springLength);
                dir.normalize();
                e.source.acc.addScaledVector(dir, force);
                e.target.acc.addScaledVector(dir, -force);
            }
        });

        // Update positions & velocities
        let totalKineticEnergy = 0;
        nodes.forEach(n => {
            n.vel.add(n.acc);
            n.vel.multiplyScalar(damping);
            n.pos.add(n.vel);
            totalKineticEnergy += n.vel.lengthSq();
        });

        // Go to sleep if stable
        if (totalKineticEnergy < 0.08) {
            isSleeping = true;
        }
    }

    function wakeSimulation() {
        isSleeping = false;
    }

    // Pre-run simulation so it starts stable
    for (let i = 0; i < 150; i++) {
        stepPhysics();
    }
    isSleeping = false; // keep it awake for a bit of dynamic settling

    // ── Build node spheres + labels ───────────────────────────────────────────
    const geoCache = {};
    function getSphereGeo(r) {
        if (!geoCache[r]) geoCache[r] = new THREE.SphereGeometry(r, 16, 16);
        return geoCache[r];
    }

    const meshToNode = new Map();

    nodes.forEach(n => {
        const col3 = new THREE.Color(n.hexCol);
        
        // Sphere Mesh
        const mesh = new THREE.Mesh(
            getSphereGeo(n.rad),
            new THREE.MeshPhongMaterial({
                color: col3,
                emissive: col3.clone().multiplyScalar(0.35),
                specular: new THREE.Color(0xffffff),
                shininess: 100
            })
        );
        mesh.position.copy(n.pos);
        scene.add(mesh);
        n.mesh = mesh;
        meshToNode.set(mesh, n);

        // Glow Ring (Torus)
        const ring = new THREE.Mesh(
            new THREE.TorusGeometry(n.rad + 2, 0.6, 6, 24),
            new THREE.MeshBasicMaterial({ color: col3, transparent: true, opacity: 0.4 })
        );
        ring.position.copy(n.pos);
        scene.add(ring);
        n.ring = ring;

        // Billboard Label Sprite
        const sprite = _makeLabel(n.label || n.id, n.hexCol);
        sprite.position.copy(n.pos).add(new THREE.Vector3(0, n.rad + 9, 0));
        scene.add(sprite);
        n.sprite = sprite;
    });

    // ── Build Edges (Lines, Arrowheads, Flow Particles) ────────────────────────
    const UP = new THREE.Vector3(0, 1, 0);
    let showParticles = true;
    const coneLen = 6;

    edges.forEach(e => {
        const edgeCol = new THREE.Color(e.hexEdge);

        // Line
        const lineGeo = new THREE.BufferGeometry();
        const positions = new Float32Array(6);
        lineGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        
        const lineMat = new THREE.LineBasicMaterial({
            color: edgeCol,
            transparent: true,
            opacity: e.edge_type === 'ast' ? 0.35 : 0.7
        });
        const line = new THREE.Line(lineGeo, lineMat);
        scene.add(line);
        e.line = line;

        // Arrowhead cone
        const cone = new THREE.Mesh(
            new THREE.ConeGeometry(1.8, coneLen, 8),
            new THREE.MeshBasicMaterial({ color: edgeCol, transparent: true, opacity: 0.85 })
        );
        scene.add(cone);
        e.cone = cone;

        // Flow Particle (Glowing Sphere)
        const particleGeo = new THREE.SphereGeometry(1.5, 6, 6);
        const particleMat = new THREE.MeshBasicMaterial({
            color: edgeCol,
            transparent: true,
            opacity: 0.9
        });
        const particleMesh = new THREE.Mesh(particleGeo, particleMat);
        scene.add(particleMesh);
        e.particleMesh = particleMesh;
    });

    // Update position of all meshes based on physics coordinates
    function updateMeshPositions() {
        nodes.forEach(n => {
            n.mesh.position.copy(n.pos);
            n.ring.position.copy(n.pos);
            n.sprite.position.copy(n.pos).add(new THREE.Vector3(0, n.rad + 9, 0));
        });

        edges.forEach(e => {
            // Update line vertices
            const posAttr = e.line.geometry.attributes.position;
            posAttr.setXYZ(0, e.source.pos.x, e.source.pos.y, e.source.pos.z);
            posAttr.setXYZ(1, e.target.pos.x, e.target.pos.y, e.target.pos.z);
            posAttr.needsUpdate = true;

            // Update arrowhead cone position and rotation
            const dir = new THREE.Vector3().subVectors(e.target.pos, e.source.pos);
            const len = dir.length();
            if (len > 0.01) {
                dir.normalize();
                e.cone.position.copy(e.target.pos).sub(dir.clone().multiplyScalar(e.target.rad + coneLen * 0.5));
                if (Math.abs(dir.dot(UP)) < 0.9999) {
                    e.cone.quaternion.setFromUnitVectors(UP, dir);
                } else {
                    e.cone.rotation.z = dir.y < 0 ? Math.PI : 0;
                }
            }

            // Update particle flow positions
            if (showParticles && e.particleMesh && e.particleMesh.visible) {
                const speed = e.edge_type === 'cfg' ? 0.012 : e.edge_type === 'dfg' ? 0.008 : 0.005;
                e.particleProgress += speed;
                if (e.particleProgress > 1) {
                    e.particleProgress = 0;
                }
                e.particleMesh.position.lerpVectors(e.source.pos, e.target.pos, e.particleProgress);
            }
        });
    }

    // Initial position update
    updateMeshPositions();

    // ── Faint reference grid ──────────────────────────────────────────────────
    const grid = new THREE.GridHelper(800, 24, 0x111122, 0x111122);
    grid.position.y = -220;
    scene.add(grid);

    // ── HUD and Control Panels (Glassmorphic CSS Overlay) ─────────────────────
    const activeFilters = { ast: true, cfg: true, dfg: true };

    const hud = document.createElement('div');
    hud.id = 'cpg3d-hud';
    hud.style.cssText = `
        position: absolute; top: 12px; left: 12px;
        background: rgba(10, 10, 25, 0.85);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 12px; padding: 12px 16px;
        font-family: Arial, sans-serif;
        color: #e2e8f0; font-size: 12px; width: 220px;
        box-shadow: 0 8px 32px 0 rgba(0, 0, 0, 0.37);
        z-index: 10;
        pointer-events: auto;
    `;
    hud.innerHTML = `
        <h4 style="margin:0 0 8px 0; color:#fff; font-size:13px; font-weight:bold; border-bottom:1px solid rgba(255,255,255,0.1); padding-bottom:6px;">CPG 3D Controller</h4>
        
        <div style="margin-bottom:10px;">
            <b style="color:#a0aec0; display:block; margin-bottom:4px; font-size:10px; text-transform:uppercase;">Layers</b>
            <label style="display:flex; align-items:center; margin-bottom:4px; cursor:pointer; user-select:none;">
                <input type="checkbox" id="chk-ast" checked style="margin-right:6px;">
                <span style="color:#3498db; font-weight:bold; margin-right:4px;">■</span> AST (Structure)
            </label>
            <label style="display:flex; align-items:center; margin-bottom:4px; cursor:pointer; user-select:none;">
                <input type="checkbox" id="chk-cfg" checked style="margin-right:6px;">
                <span style="color:#2ecc71; font-weight:bold; margin-right:4px;">■</span> CFG (Control Flow)
            </label>
            <label style="display:flex; align-items:center; cursor:pointer; user-select:none;">
                <input type="checkbox" id="chk-dfg" checked style="margin-right:6px;">
                <span style="color:#e74c3c; font-weight:bold; margin-right:4px;">■</span> DFG (Data Flow)
            </label>
        </div>

        <div style="margin-bottom:10px; border-top:1px solid rgba(255,255,255,0.05); padding-top:8px;">
            <b style="color:#a0aec0; display:block; margin-bottom:4px; font-size:10px; text-transform:uppercase;">Simulation</b>
            <label style="display:flex; align-items:center; margin-bottom:4px; cursor:pointer; user-select:none;">
                <input type="checkbox" id="chk-rotate" checked style="margin-right:6px;">
                Auto-Rotate Graph
            </label>
            <label style="display:flex; align-items:center; cursor:pointer; user-select:none;">
                <input type="checkbox" id="chk-particles" checked style="margin-right:6px;">
                Flowing Data Particles
            </label>
        </div>

        <div style="border-top:1px solid rgba(255,255,255,0.05); padding-top:8px;">
            <input type="text" id="cpg3d-search" placeholder="🔍 Search node label..." 
                   style="width:100%; background:rgba(0,0,0,0.4); border:1px solid rgba(255,255,255,0.15); 
                          border-radius:6px; padding:6px 8px; color:#fff; font-size:11px; outline:none;">
        </div>
    `;
    container.style.position = 'relative';
    container.appendChild(hud);

    // Node Info Details Overlay
    const infoPanel = document.createElement('div');
    infoPanel.id = 'cpg3d-info-panel';
    infoPanel.style.cssText = `
        position: absolute; top: 12px; right: 12px;
        background: rgba(10, 10, 25, 0.85);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 12px; padding: 12px 16px;
        font-family: Arial, sans-serif;
        color: #e2e8f0; font-size: 12px; width: 240px;
        box-shadow: 0 8px 32px 0 rgba(0, 0, 0, 0.37);
        display: none;
        z-index: 10;
        pointer-events: auto;
    `;
    container.appendChild(infoPanel);

    function updateVisibility() {
        nodes.forEach(n => {
            let visible = true;
            if (n.cpg_type === 'ast' && !activeFilters.ast) visible = false;
            if (n.cpg_type === 'cfg' && !activeFilters.cfg) visible = false;
            if (['variable', 'constant', 'operator', 'function'].includes(n.cpg_type) && !activeFilters.dfg) visible = false;

            n.mesh.visible = visible;
            n.ring.visible = visible;
            n.sprite.visible = visible;
        });

        edges.forEach(e => {
            let visible = true;
            if (e.edge_type === 'ast' && !activeFilters.ast) visible = false;
            if (e.edge_type === 'cfg' && !activeFilters.cfg) visible = false;
            if (e.edge_type === 'dfg' && !activeFilters.dfg) visible = false;

            if (e.source && !e.source.mesh.visible) visible = false;
            if (e.target && !e.target.mesh.visible) visible = false;

            e.line.visible = visible;
            e.cone.visible = visible;
            if (e.particleMesh) {
                e.particleMesh.visible = visible && showParticles;
            }
        });
    }

    // Wire up events
    hud.querySelector('#chk-ast').addEventListener('change', (e) => {
        activeFilters.ast = e.target.checked;
        updateVisibility();
        wakeSimulation();
    });
    hud.querySelector('#chk-cfg').addEventListener('change', (e) => {
        activeFilters.cfg = e.target.checked;
        updateVisibility();
        wakeSimulation();
    });
    hud.querySelector('#chk-dfg').addEventListener('change', (e) => {
        activeFilters.dfg = e.target.checked;
        updateVisibility();
        wakeSimulation();
    });
    hud.querySelector('#chk-rotate').addEventListener('change', (e) => {
        controls.autoRotate = e.target.checked;
    });
    hud.querySelector('#chk-particles').addEventListener('change', (e) => {
        showParticles = e.target.checked;
        updateVisibility();
    });

    // Search bar functionality
    const searchInput = hud.querySelector('#cpg3d-search');
    searchInput.addEventListener('input', (event) => {
        const query = event.target.value.toLowerCase().trim();
        if (!query) {
            selectNode(null);
            return;
        }
        const match = nodes.find(n => 
            (n.label && n.label.toLowerCase().includes(query)) || 
            n.id.toLowerCase().includes(query)
        );
        if (match) {
            selectNode(match);
            controls.target.copy(match.pos);
            camera.position.copy(match.pos).add(new THREE.Vector3(0, 50, 180));
            wakeSimulation();
        }
    });

    // ── Interactive Hover & Raycasting ────────────────────────────────────────
    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let hoveredNode = null;
    let selectedNode = null;

    function selectNode(selected) {
        selectedNode = selected;

        if (!selected) {
            // Restore all node opacities & materials
            nodes.forEach(n => {
                n.mesh.material.transparent = false;
                n.mesh.material.opacity = 1.0;
                n.sprite.material.opacity = 1.0;
                n.ring.material.opacity = 0.4;
            });
            edges.forEach(e => {
                e.line.material.opacity = e.edge_type === 'ast' ? 0.35 : 0.7;
                e.cone.material.opacity = 0.85;
                if (e.particleMesh) e.particleMesh.material.opacity = 0.9;
            });
            infoPanel.style.display = 'none';
            return;
        }

        // Highlight selected node and directly connected neighbors
        const connectedNodes = new Set();
        connectedNodes.add(selected.id);

        edges.forEach(e => {
            if (e.source.id === selected.id) connectedNodes.add(e.target.id);
            if (e.target.id === selected.id) connectedNodes.add(e.source.id);
        });

        // Update opacity for nodes
        nodes.forEach(n => {
            const isConnected = connectedNodes.has(n.id);
            const isSelf = n.id === selected.id;
            n.mesh.material.transparent = true;
            n.mesh.material.opacity = isSelf ? 1.0 : (isConnected ? 0.8 : 0.15);
            n.sprite.material.opacity = isSelf ? 1.0 : (isConnected ? 0.6 : 0.1);
            n.ring.material.opacity = isSelf ? 0.8 : (isConnected ? 0.3 : 0.05);
        });

        // Update opacity for edges
        edges.forEach(e => {
            const isConnected = (e.source.id === selected.id || e.target.id === selected.id);
            e.line.material.opacity = isConnected ? 0.9 : 0.05;
            e.cone.material.opacity = isConnected ? 0.9 : 0.05;
            if (e.particleMesh) {
                e.particleMesh.material.opacity = isConnected ? 0.95 : 0.05;
            }
        });

        // Populate and display info panel
        infoPanel.style.display = 'block';
        infoPanel.innerHTML = `
            <div style="font-weight:bold; font-size:13px; color:#fff; margin-bottom:8px; border-bottom:1px solid rgba(255,255,255,0.15); padding-bottom:4px; display:flex; justify-content:space-between; align-items:center;">
                <span>Node Details</span>
                <span onclick="document.getElementById('cpg3d-info-panel').style.display='none';" style="cursor:pointer; color:#a0aec0; font-size:14px;">&times;</span>
            </div>
            <div style="margin-bottom:6px;"><span style="color:#94a3b8">Node ID:</span> <code style="color:#fb923c; font-weight:bold;">${selected.id}</code></div>
            <div style="margin-bottom:6px;"><span style="color:#94a3b8">Type:</span> <span style="background:${selected.hexCol}; color:#000; padding:2px 6px; border-radius:4px; font-size:10px; font-weight:bold; text-transform:uppercase;">${selected.cpg_type}</span></div>
            <div><span style="color:#94a3b8">Label/Source:</span></div>
            <pre style="background:rgba(0,0,0,0.45); padding:6px; border-radius:6px; color:#f1f5f9; font-size:11px; white-space:pre-wrap; max-height:100px; overflow-y:auto; margin-top:4px; font-family:Consolas, monospace; border:1px solid rgba(255,255,255,0.05);">${selected.label || selected.id}</pre>
        `;
    }

    function onPointerMove(event) {
        const rect = renderer.domElement.getBoundingClientRect();
        mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

        raycaster.setFromCamera(mouse, camera);
        const visibleMeshes = nodes.filter(n => n.mesh.visible).map(n => n.mesh);
        const intersects = raycaster.intersectObjects(visibleMeshes);

        if (intersects.length > 0) {
            const hitMesh = intersects[0].object;
            const node = meshToNode.get(hitMesh);
            if (hoveredNode !== node) {
                if (hoveredNode) {
                    hoveredNode.mesh.scale.set(1, 1, 1);
                }
                hoveredNode = node;
                hoveredNode.mesh.scale.set(1.3, 1.3, 1.3);
                renderer.domElement.style.cursor = 'pointer';
            }
        } else {
            if (hoveredNode) {
                hoveredNode.mesh.scale.set(1, 1, 1);
                hoveredNode = null;
            }
            renderer.domElement.style.cursor = 'default';
        }
    }

    function onPointerDown(event) {
        const rect = renderer.domElement.getBoundingClientRect();
        mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

        raycaster.setFromCamera(mouse, camera);
        const visibleMeshes = nodes.filter(n => n.mesh.visible).map(n => n.mesh);
        const intersects = raycaster.intersectObjects(visibleMeshes);

        if (intersects.length > 0) {
            const hitMesh = intersects[0].object;
            const node = meshToNode.get(hitMesh);
            selectNode(node);
        } else {
            if (event.target === renderer.domElement) {
                selectNode(null);
            }
        }
    }

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);

    // ── Animation Loop ────────────────────────────────────────────────────────
    function animate() {
        _3dAnimId = requestAnimationFrame(animate);

        // Physics step (if active)
        if (!isSleeping) {
            stepPhysics();
        }

        // Always update mesh coordinates
        updateMeshPositions();

        // Animate glowing rings (independent of physics)
        nodes.forEach(n => {
            if (n.ring.visible) {
                n.ring.rotation.x += 0.01;
                n.ring.rotation.z += 0.007;
            }
        });

        controls.update();
        renderer.render(scene, camera);
    }
    animate();

    // ── Responsive Resize ─────────────────────────────────────────────────────
    _3dResizeObserver = new ResizeObserver(() => {
        const w = container.clientWidth, h = container.clientHeight;
        if (w > 10 && h > 10) {
            renderer.setSize(w, h);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
        }
    });
    _3dResizeObserver.observe(container);
}



// =============================================================================
// AST → Treant helpers
// =============================================================================

function convertToTreant(node) {
    if (!node) return null;
    const name = node.name || '';
    if (!name) {
        if (node.children && node.children.length) return convertToTreant(node.children[0]);
        return null;
    }

    let css = 'nodeStructure';
    if (name.includes('BinaryOp') || name.includes('UnaryOp') || name.includes('Constant'))
        css = 'nodeExpression';
    else if (name.includes('Identifier'))
        css = 'nodeIdentifier';
    else if (['If','Loop','Return','Assignment','Declaration','Function Call']
              .some(k => name.includes(k)))
        css = 'nodeStatement';

    const tn = { HTMLclass: css, text: { name }, children: [] };
    (node.children || []).forEach(c => {
        const cv = convertToTreant(c);
        if (cv) tn.children.push(cv);
    });
    return tn;
}

function getAstNodeType(name) {
    if (!name) return 'structure';
    if (name.includes('Identifier')) return 'identifier';
    if (name.includes('Constant')) return 'constant';
    if (name.includes('BinaryOp') || name.includes('UnaryOp') || name.includes('Condition')) return 'expression';
    if (['If', 'Loop', 'Return', 'Assignment', 'Declaration', 'Function Call', 'Block']
        .some(k => name.includes(k))) return 'statement';
    return 'structure';
}

function astToCytoscapeElements(astData) {
    const elements = [];
    let counter = 0;

    function walk(node, parentId = null) {
        if (!node) return;

        const name = node.name || '';
        const children = node.children || [];
        if (!name) {
            children.forEach(child => walk(child, parentId));
            return;
        }

        const id = `ast_${counter++}`;
        elements.push({
            data: {
                id,
                label: name,
                type: getAstNodeType(name)
            }
        });

        if (parentId) {
            elements.push({
                data: {
                    id: `ast_edge_${parentId}_${id}`,
                    source: parentId,
                    target: id
                }
            });
        }

        children.forEach(child => walk(child, id));
    }

    walk(astData);
    return elements;
}

function renderTreantAST(astData) {
    const container = document.getElementById('ast-tree');
    container.innerHTML = '';

    if (_astCy) {
        _astCy.destroy();
        _astCy = null;
    }

    const elements = astToCytoscapeElements(astData);
    if (!elements.length) {
        container.innerHTML = '<div class="graph-empty-state">No AST generated for this program</div>';
        return;
    }

    _astCy = cytoscape({
        container,
        elements,
        style: [
            { selector: 'node', style: {
                label: 'data(label)',
                'background-color': '#8b5cf6',
                'text-valign': 'center',
                'text-halign': 'center',
                color: '#f8fafc',
                'font-family': 'Inter, sans-serif',
                'font-size': '11px',
                'font-weight': '700',
                'text-wrap': 'wrap',
                'text-max-width': '136px',
                width: '154px',
                height: '54px',
                shape: 'round-rectangle',
                'border-width': 1.5,
                'border-color': 'rgba(255,255,255,0.22)',
                'shadow-blur': 10,
                'shadow-color': '#8b5cf6',
                'shadow-opacity': 0.35
            }},
            { selector: 'node[type="structure"]', style: {
                'background-color': '#3b1f68',
                'border-color': 'rgba(167,139,250,0.55)',
                'shadow-color': '#8b5cf6'
            }},
            { selector: 'node[type="statement"]', style: {
                'background-color': '#065f46',
                'border-color': 'rgba(52,211,153,0.55)',
                'shadow-color': '#10b981'
            }},
            { selector: 'node[type="expression"]', style: {
                'background-color': '#78350f',
                'border-color': 'rgba(251,191,36,0.55)',
                'shadow-color': '#f59e0b',
                width: '140px',
                height: '50px'
            }},
            { selector: 'node[type="constant"]', style: {
                'background-color': '#92400e',
                'border-color': 'rgba(251,191,36,0.55)',
                'shadow-color': '#f59e0b',
                width: '128px',
                height: '48px',
                shape: 'round-rectangle'
            }},
            { selector: 'node[type="identifier"]', style: {
                'background-color': '#1e3a8a',
                'border-color': 'rgba(96,165,250,0.65)',
                'shadow-color': '#3b82f6',
                width: '88px',
                height: '88px',
                shape: 'ellipse',
                'text-max-width': '72px'
            }},
            { selector: 'edge', style: {
                width: 2,
                'line-color': 'rgba(99,102,241,0.65)',
                'target-arrow-color': 'rgba(99,102,241,0.85)',
                'target-arrow-shape': 'triangle',
                'curve-style': 'taxi',
                'taxi-direction': 'downward',
                'taxi-turn': '32px',
                'arrow-scale': 1.1
            }}
        ],
        layout: {
            name: 'breadthfirst',
            directed: true,
            padding: 90,
            spacingFactor: 2.05,
            avoidOverlap: true,
            nodeDimensionsIncludeLabels: true,
            animate: false
        },
        wheelSensitivity: 0.16
    });
    _astCy.ready(() => _layoutAstGraph());
}

// ── Tab Switcher ─────────────────────────────────────────────────────────────
function switchTab(tabId) {
    document.querySelectorAll('.tab-content').forEach(el => {
        el.classList.add('hidden');
        el.style.display = 'none';
    });
    document.querySelectorAll('.tab-btn').forEach(el => {
        el.classList.remove('active', 'border-b-2', 'border-indigo-500', 'text-slate-100');
        el.classList.add('text-slate-400');
    });

    const targetTab = document.getElementById(`tab-${tabId}`);
    if (targetTab) {
        targetTab.classList.remove('hidden');
        // Use flex for IR/CPG/Graphs tabs that need column layout
        targetTab.style.display = 'flex';
        targetTab.style.flexDirection = 'column';
        targetTab.style.gap = '1.5rem';
    }

    const clickedBtn = (typeof event !== 'undefined' && event && event.currentTarget)
        ? event.currentTarget
        : document.querySelector(`.tab-btn[onclick*="${tabId}"]`);
    if (clickedBtn) {
        clickedBtn.classList.remove('text-slate-400');
        clickedBtn.classList.add('active', 'border-b-2', 'border-indigo-500', 'text-slate-100');
    }

    if (tabId === 'graphs') {
        _layoutAstGraph();
        if (_cfgSource) {
            _renderMermaidCfg(_cfgSource);
        }
        _fitCytoscapeGraph(_dfgCy);
    }

    // Trigger tab-specific layout updates (lazy init 3D if visible)
    if (tabId === 'cpg' && _cpgCache && !_3dBuilt) {
        const graph3d = document.getElementById('cpgGraph3d');
        if (graph3d.style.display !== 'none') {
            _build3D(_cpgCache, graph3d);
            _3dBuilt = true;
        }
    }
    if (tabId === 'cpg') {
        _fitCytoscapeGraph(_cpgCy, 48);
    }
}
window.switchTab = switchTab;
window.addEventListener('resize', () => {
    _refitVisibleGraphs();
});

// ── Export PDF Report ────────────────────────────────────────────────────────
async function exportPDF() {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();

    // Page theme color (indigo: RGB 79, 70, 229)
    const primaryColor = [79, 70, 229];

    // Document Title & Header Banner
    doc.setFillColor(...primaryColor);
    doc.rect(0, 0, 210, 30, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(20);
    doc.text("C Static Analysis Report", 15, 20);

    // Subtext date
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.text(`Generated on: ${new Date().toLocaleString()}`, 135, 20);

    // C source code section
    doc.setTextColor(30, 41, 59);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.text("C Source Code Input", 15, 42);

    const codeVal = document.getElementById('code').value || '// No code entered';
    doc.setFont("courier", "normal");
    doc.setFontSize(9);
    doc.setTextColor(51, 65, 85);

    // Split text into rows to prevent overflow
    const codeLines = doc.splitTextToSize(codeVal, 180);
    const codeHeight = Math.min(100, codeLines.length * 5 + 6);
    // Draw background for code
    doc.setFillColor(248, 250, 252);
    doc.rect(15, 46, 180, codeHeight, 'F');
    doc.rect(15, 46, 180, codeHeight, 'D');
    doc.text(codeLines.slice(0, 18), 20, 52); // display first 18 lines or similar

    // Complexity Info
    const complexity = document.getElementById('complexityValue').textContent || 'N/A';
    const rating = document.getElementById('complexityRating').textContent || 'N/A';

    let compY = 46 + codeHeight + 15;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(30, 41, 59);
    doc.text("Metrics & Risk Analysis", 15, compY);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.text(`Cyclomatic Complexity Score: `, 15, compY + 8);
    doc.setFont("helvetica", "bold");
    doc.text(complexity, 68, compY + 8);

    doc.setFont("helvetica", "normal");
    doc.text(`Complexity Level Rating: `, 15, compY + 14);
    doc.setFont("helvetica", "bold");
    doc.text(rating, 60, compY + 14);

    // Tokens page
    doc.addPage();
    doc.setFillColor(...primaryColor);
    doc.rect(0, 0, 210, 15, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text("Lexical Tokens Table", 15, 10);

    // Get rows from DOM
    const tokenRows = [];
    document.querySelectorAll('#tokenTable tbody tr').forEach(tr => {
        const tds = tr.querySelectorAll('td');
        if (tds.length === 4) {
            tokenRows.push([tds[0].textContent, tds[1].textContent, tds[2].textContent, tds[3].textContent]);
        }
    });

    doc.autoTable({
        startY: 22,
        head: [['Line', 'Lexeme', 'Token Type', 'Category']],
        body: tokenRows,
        theme: 'striped',
        headStyles: { fillColor: primaryColor }
    });

    // Symbol Table on same or new page
    let currentY = doc.lastAutoTable.finalY + 12;
    // Check page overflow
    if (currentY > 230) {
        doc.addPage();
        currentY = 25;
    }

    doc.setTextColor(30, 41, 59);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.text("Symbol Table", 15, currentY);

    const symbolRows = [];
    document.querySelectorAll('#symbolTable tbody tr').forEach(tr => {
        const tds = tr.querySelectorAll('td');
        if (tds.length === 3) {
            symbolRows.push([tds[0].textContent, tds[1].textContent, tds[2].textContent]);
        }
    });

    doc.autoTable({
        startY: currentY + 4,
        head: [['Identifier', 'Data Type', 'Declaration Line']],
        body: symbolRows,
        theme: 'striped',
        headStyles: { fillColor: primaryColor }
    });

    // Intermediate representation page
    doc.addPage();
    doc.setFillColor(...primaryColor);
    doc.rect(0, 0, 210, 15, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text("Intermediate Representation (IR)", 15, 10);

    doc.setTextColor(30, 41, 59);
    doc.setFontSize(13);
    doc.text("Three Address Code (TAC)", 15, 25);

    const tacText = document.getElementById('tacOutput').textContent || '(No TAC generated)';
    doc.setFont("courier", "normal");
    doc.setFontSize(9);
    const tacLines = doc.splitTextToSize(tacText, 180);
    doc.text(tacLines, 15, 32);

    let dagY = 32 + (tacLines.length * 4.5) + 10;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(30, 41, 59);
    doc.text("DAG Optimization (CSE)", 15, dagY);

    const dagText = document.getElementById('dagOutput').textContent || '(No optimized TAC generated)';
    doc.setFont("courier", "normal");
    doc.setFontSize(9);
    const dagLines = doc.splitTextToSize(dagText, 180);
    doc.text(dagLines, 15, dagY + 7);

    let quadY = dagY + 7 + (dagLines.length * 4.5) + 12;
    if (quadY > 230) {
        doc.addPage();
        quadY = 25;
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(30, 41, 59);
    doc.text("Quadruples Table", 15, quadY);

    const quadRows = [];
    document.querySelectorAll('#quadruplesTable tbody tr').forEach(tr => {
        const tds = tr.querySelectorAll('td');
        if (tds.length === 4) {
            quadRows.push([tds[0].textContent, tds[1].textContent, tds[2].textContent, tds[3].textContent]);
        }
    });

    doc.autoTable({
        startY: quadY + 4,
        head: [['Operation', 'Argument 1', 'Argument 2', 'Result']],
        body: quadRows,
        theme: 'striped',
        headStyles: { fillColor: primaryColor }
    });

    // --- Include only visible visual graph (one per page), arranged and centered ---
    try {
        await new Promise(r => requestAnimationFrame(r));

        const pageW = doc.internal.pageSize.getWidth();
        const pageH = doc.internal.pageSize.getHeight();
        const margin = 10; // mm
        const maxW = pageW - margin * 2;
        const maxH = pageH - 30; // leave header space

        // helper to draw image centered with aspect preservation
        const drawImageCentered = async (dataUrl) => {
            return new Promise(resolve => {
                const img = new Image();
                img.onload = () => {
                    const iw = img.naturalWidth, ih = img.naturalHeight;
                    const ratio = Math.min(maxW / iw, maxH / ih);
                    const dw = iw * ratio, dh = ih * ratio;
                    const x = (pageW - dw) / 2;
                    const y = 18;
                    doc.addPage();
                    doc.setFillColor(...primaryColor);
                    doc.rect(0, 0, pageW, 15, 'F');
                    doc.setTextColor(255,255,255); doc.setFontSize(11);
                    resolve({ img, x, y, dw, dh });
                };
                img.onerror = () => resolve(null);
                img.src = dataUrl;
            });
        };

        // Helper: convert SVG element to PNG data URL with given dimensions
        const svgToPng = (svgEl, w = 1200, h = 720) => new Promise(resolve => {
            try {
                const svgStr = new XMLSerializer().serializeToString(svgEl);
                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    canvas.width = w; canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#ffffff'; ctx.fillRect(0,0,w,h);
                    ctx.drawImage(img, 0, 0, w, h);
                    resolve(canvas.toDataURL('image/png'));
                };
                img.onerror = () => resolve(null);
                img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr);
            } catch (e) { resolve(null); }
        });

        // Build list of candidate graphs (only those visible in the page)
        const candidates = [];

        // AST
        const astContainer = document.getElementById('ast-tree');
        if (astContainer && astContainer.offsetParent !== null && window._astCy && _astCy.nodes().length) {
            try {
                const png = _astCy.png({ full: true });
                const dataUrl = png.startsWith('data:') ? png : 'data:image/png;base64,' + png;
                candidates.push({ title: 'Abstract Syntax Tree (AST)', dataUrl });
            } catch (e) { /* ignore */ }
        }

        // CFG (Mermaid SVG)
        const cfgDiv = document.getElementById('cfgGraph');
        if (cfgDiv && cfgDiv.offsetParent !== null) {
            const svgEl = cfgDiv.querySelector('svg');
            if (svgEl) {
                const png = await svgToPng(svgEl, 1400, 900);
                if (png) candidates.push({ title: 'Control Flow Graph (CFG)', dataUrl: png });
            }
        }

        // DFG
        const dfgContainer = document.getElementById('dfgGraph');
        if (dfgContainer && dfgContainer.offsetParent !== null && window._dfgCy && _dfgCy.nodes().length) {
            try {
                const png = _dfgCy.png({ full: true });
                const dataUrl = png.startsWith('data:') ? png : 'data:image/png;base64,' + png;
                candidates.push({ title: 'Data Flow Graph (DFG)', dataUrl });
            } catch (e) { }
        }

        // CPG 2D
        const cpgContainer = document.getElementById('cpgGraph');
        if (cpgContainer && cpgContainer.offsetParent !== null && window._cpgCy && _cpgCy.nodes().length) {
            try {
                const png = _cpgCy.png({ full: true });
                const dataUrl = png.startsWith('data:') ? png : 'data:image/png;base64,' + png;
                candidates.push({ title: 'Code Property Graph (CPG) — 2D', dataUrl });
            } catch (e) { }
        }

        // If multiple graphs visible, include them all; otherwise include the single visible one.
        // The `candidates` list already respects what's visible. Draw each on its own page, centered.
        // If nothing captured yet, try html2canvas screenshot fallback
        if (candidates.length === 0) {
            try {
                if (typeof html2canvas === 'undefined') {
                    await new Promise((res, rej) => {
                        const s = document.createElement('script');
                        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
                        s.onload = res; s.onerror = rej; document.head.appendChild(s);
                    });
                }

                const ids = ['ast-tree','cfgGraph','dfgGraph','cpgGraph'];
                for (const id of ids) {
                    const el = document.getElementById(id);
                    if (!el || el.offsetParent === null) continue;
                    try {
                        const canvas = await html2canvas(el, { backgroundColor: '#ffffff', scale: 2 });
                        const dataUrl = canvas.toDataURL('image/png');
                        const titleMap = { 'ast-tree': 'Abstract Syntax Tree (AST)', 'cfgGraph': 'Control Flow Graph (CFG)', 'dfgGraph': 'Data Flow Graph (DFG)', 'cpgGraph': 'Code Property Graph (CPG) — 2D' };
                        candidates.push({ title: titleMap[id] || id, dataUrl });
                        // only take a single photo if user requested single graph behavior
                        // but keep capturing all visible graphs as fallback
                    } catch (e) { /* ignore per-container errors */ }
                }
            } catch (e) {
                console.warn('html2canvas fallback failed', e);
            }
        }

        for (const g of candidates) {
            const meta = await drawImageCentered(g.dataUrl);
            if (!meta) continue;
            // draw title
            doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(30,41,59);
            doc.text(g.title, margin, 12);
            // add image
            doc.addImage(g.dataUrl, 'PNG', meta.x, meta.y, meta.dw, meta.dh);
        }

        // If no visible graph found, include nothing extra
    } catch (e) {
        console.warn('Graph capture for PDF failed:', e);
    }

    // Save report (remove leading blank page if necessary)
    try { doc.save("c-analysis-report.pdf"); } catch (e) { console.error(e); }
}


window.exportPDF = exportPDF;
