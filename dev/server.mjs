import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(__dirname, '..');
const requestedPort = Number.parseInt(process.env.PORT || '4173', 10);

const mimeTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);

function clampInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(value || '', 10);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.max(min, Math.min(max, parsed));
}

function createMockGraph(searchParams) {
  const ancestorDepth = clampInteger(searchParams.get('ancestor_depth'), 2, 0, 4);
  const descendantDepth = clampInteger(searchParams.get('descendant_depth'), 2, 0, 4);
  const limit = clampInteger(searchParams.get('limit'), 60, 3, 160);
  const includeSpouses = searchParams.get('include_spouses') !== '0';
  const nodes = [];
  const edges = [];
  let truncated = false;

  function addNode(id, generation, label, sex) {
    if (nodes.some((node) => node.id === id)) {
      return true;
    }

    if (nodes.length >= limit) {
      truncated = true;
      return false;
    }

    nodes.push({
      id,
      type: 'individual',
      label,
      url: '#',
      sex,
      lifespan: null,
      generation,
      thumbnail: null,
      isRoot: id === 'I1',
      isImplex: false,
    });

    return true;
  }

  function addEdge(from, to, kind) {
    edges.push({
      id: `${from}-${to}-${kind}`,
      from,
      to,
      kind,
    });
  }

  addNode('I1', 0, 'Persona raiz', 'M');

  // Extra family branches make the local fixture exercise siblings and cousins.
  const siblingIds = ['B1', 'B2'];
  siblingIds.forEach((siblingId, index) => {
    if (!addNode(siblingId, 0, `Hermano ${index + 1}`, index === 0 ? 'M' : 'F')) {
      return;
    }

    addEdge('I1', siblingId, 'SIBLING');

    if (includeSpouses) {
      const spouseId = `BS${index + 1}`;
      if (addNode(spouseId, 0, `Conyuge hermano ${index + 1}`, index === 0 ? 'F' : 'M')) {
        addEdge(siblingId, spouseId, 'SPOUSE');
      }
    }

    // Children of siblings are cousins of the root. Their children add
    // another descendant generation to the fixture.
    for (let childIndex = 1; childIndex <= 2; childIndex += 1) {
      const cousinId = `C${index + 1}-${childIndex}`;
      if (!addNode(cousinId, -1, `Primo ${index + 1}.${childIndex}`, childIndex % 2 === 0 ? 'F' : 'M')) {
        continue;
      }

      addEdge(siblingId, cousinId, 'PARENT');

      const cousinChildId = `CN${index + 1}-${childIndex}`;
      if (addNode(cousinChildId, -2, `Hijo del primo ${index + 1}.${childIndex}`, 'M')) {
        addEdge(cousinId, cousinChildId, 'PARENT');
      }
    }
  });

  let ancestorFrontier = ['I1'];
  for (let level = 1; level <= ancestorDepth && !truncated; level += 1) {
    const next = [];

    ancestorFrontier.forEach((childId, index) => {
      const fatherId = `A${level}-${index}-F`;
      const motherId = `A${level}-${index}-M`;

      if (addNode(fatherId, level, `Padre ${level}.${index + 1}`, 'M')) {
        addEdge(childId, fatherId, 'CHILD');
        next.push(fatherId);
      }

      if (addNode(motherId, level, `Madre ${level}.${index + 1}`, 'F')) {
        addEdge(childId, motherId, 'CHILD');
        next.push(motherId);
      }
    });

    ancestorFrontier = next;
  }

  let descendantFrontier = ['I1'];
  for (let level = 1; level <= descendantDepth && !truncated; level += 1) {
    const next = [];

    descendantFrontier.forEach((parentId, index) => {
      if (includeSpouses) {
        const spouseId = `S${level}-${index}`;
        if (addNode(spouseId, 1 - level, `Conyuge ${level}.${index + 1}`, level % 2 === 0 ? 'M' : 'F')) {
          addEdge(parentId, spouseId, 'SPOUSE');
        }
      }

      const childrenPerParent = level === 1 ? 3 : 2;
      for (let childIndex = 1; childIndex <= childrenPerParent && !truncated; childIndex += 1) {
        const childId = `D${level}-${index}-${childIndex}`;
        if (addNode(childId, -level, `Desc ${level}.${index + 1}.${childIndex}`, childIndex % 2 === 0 ? 'F' : 'M')) {
          addEdge(parentId, childId, 'PARENT');
          next.push(childId);

          if (level === 2) {
            const grandchildId = `G${level}-${index}-${childIndex}`;
            if (addNode(grandchildId, -3, `Nieto ${index + 1}.${childIndex}`, 'F')) {
              addEdge(childId, grandchildId, 'PARENT');
            }
          }
        }
      }
    });

    descendantFrontier = next;
  }

  return {
    root: 'I1',
    layout: 'vertical',
    nodes,
    edges,
    meta: {
      truncated,
      limit,
      nodeCount: nodes.length,
      edgeCount: edges.length,
    },
  };
}

function sendJson(response, value) {
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(value, null, 2));
}

async function sendFile(response, filePath) {
  const fileStat = await stat(filePath);

  if (!fileStat.isFile()) {
    response.writeHead(404);
    response.end('Not found');
    return;
  }

  response.writeHead(200, {
    'content-type': mimeTypes.get(extname(filePath)) || 'application/octet-stream',
    'content-length': fileStat.size,
    'cache-control': 'no-store',
  });

  createReadStream(filePath).pipe(response);
}

function resolvePublicPath(pathname) {
  const routePath = pathname === '/' ? '/dev/fixture.html' : pathname;
  const decodedPath = decodeURIComponent(routePath);
  const filePath = normalize(join(root, decodedPath));

  if (!filePath.startsWith(root)) {
    return null;
  }

  return filePath;
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', `http://${request.headers.host}`);

    if (url.pathname === '/api/graph') {
      sendJson(response, createMockGraph(url.searchParams));
      return;
    }

    const filePath = resolvePublicPath(url.pathname);

    if (!filePath) {
      response.writeHead(403);
      response.end('Forbidden');
      return;
    }

    await sendFile(response, filePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      response.writeHead(404);
      response.end('Not found');
      return;
    }

    response.writeHead(500);
    response.end(error.message);
  }
});

function listen(port) {
  server.once('error', (error) => {
    if (error.code === 'EADDRINUSE' && port < requestedPort + 20) {
      listen(port + 1);
      return;
    }

    throw error;
  });

  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    console.log(`Improved Tree fixture: http://127.0.0.1:${address.port}/`);
  });
}

listen(requestedPort);
