/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	var __webpack_modules__ = ({

/***/ "./src/js/TreeRenderer.js"
/*!********************************!*\
  !*** ./src/js/TreeRenderer.js ***!
  \********************************/
(__unused_webpack_module, __webpack_exports__, __webpack_require__) {

__webpack_require__.r(__webpack_exports__);
/* harmony export */ __webpack_require__.d(__webpack_exports__, {
/* harmony export */   "default": () => (/* binding */ TreeRenderer)
/* harmony export */ });
function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }
function _toConsumableArray(r) { return _arrayWithoutHoles(r) || _iterableToArray(r) || _unsupportedIterableToArray(r) || _nonIterableSpread(); }
function _nonIterableSpread() { throw new TypeError("Invalid attempt to spread non-iterable instance.\nIn order to be iterable, non-array objects must have a [Symbol.iterator]() method."); }
function _unsupportedIterableToArray(r, a) { if (r) { if ("string" == typeof r) return _arrayLikeToArray(r, a); var t = {}.toString.call(r).slice(8, -1); return "Object" === t && r.constructor && (t = r.constructor.name), "Map" === t || "Set" === t ? Array.from(r) : "Arguments" === t || /^(?:Ui|I)nt(?:8|16|32)(?:Clamped)?Array$/.test(t) ? _arrayLikeToArray(r, a) : void 0; } }
function _iterableToArray(r) { if ("undefined" != typeof Symbol && null != r[Symbol.iterator] || null != r["@@iterator"]) return Array.from(r); }
function _arrayWithoutHoles(r) { if (Array.isArray(r)) return _arrayLikeToArray(r); }
function _arrayLikeToArray(r, a) { (null == a || a > r.length) && (a = r.length); for (var e = 0, n = Array(a); e < a; e++) n[e] = r[e]; return n; }
function ownKeys(e, r) { var t = Object.keys(e); if (Object.getOwnPropertySymbols) { var o = Object.getOwnPropertySymbols(e); r && (o = o.filter(function (r) { return Object.getOwnPropertyDescriptor(e, r).enumerable; })), t.push.apply(t, o); } return t; }
function _objectSpread(e) { for (var r = 1; r < arguments.length; r++) { var t = null != arguments[r] ? arguments[r] : {}; r % 2 ? ownKeys(Object(t), !0).forEach(function (r) { _defineProperty(e, r, t[r]); }) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e, Object.getOwnPropertyDescriptors(t)) : ownKeys(Object(t)).forEach(function (r) { Object.defineProperty(e, r, Object.getOwnPropertyDescriptor(t, r)); }); } return e; }
function _defineProperty(e, r, t) { return (r = _toPropertyKey(r)) in e ? Object.defineProperty(e, r, { value: t, enumerable: !0, configurable: !0, writable: !0 }) : e[r] = t, e; }
function _classCallCheck(a, n) { if (!(a instanceof n)) throw new TypeError("Cannot call a class as a function"); }
function _defineProperties(e, r) { for (var t = 0; t < r.length; t++) { var o = r[t]; o.enumerable = o.enumerable || !1, o.configurable = !0, "value" in o && (o.writable = !0), Object.defineProperty(e, _toPropertyKey(o.key), o); } }
function _createClass(e, r, t) { return r && _defineProperties(e.prototype, r), t && _defineProperties(e, t), Object.defineProperty(e, "prototype", { writable: !1 }), e; }
function _toPropertyKey(t) { var i = _toPrimitive(t, "string"); return "symbol" == _typeof(i) ? i : i + ""; }
function _toPrimitive(t, r) { if ("object" != _typeof(t) || !t) return t; var e = t[Symbol.toPrimitive]; if (void 0 !== e) { var i = e.call(t, r || "default"); if ("object" != _typeof(i)) return i; throw new TypeError("@@toPrimitive must return a primitive value."); } return ("string" === r ? String : Number)(t); }
/**
 * TreeRenderer - Handles SVG rendering and interaction
 */
var TreeRenderer = /*#__PURE__*/function () {
  function TreeRenderer(svgElement) {
    var _svgElement$parentEle, _svgElement$parentEle2;
    var options = arguments.length > 1 && arguments[1] !== undefined ? arguments[1] : {};
    _classCallCheck(this, TreeRenderer);
    this.svg = svgElement;
    this.config = _objectSpread({
      nodeSize: options.nodeSize || 100,
      genSpacing: options.genSpacing || 150,
      siblingSpacing: options.siblingSpacing || 120
    }, options);
    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.currentGraph = null;
    this.loading = (_svgElement$parentEle = svgElement.parentElement) === null || _svgElement$parentEle === void 0 ? void 0 : _svgElement$parentEle.querySelector('[data-loading]');
    this.truncatedNotice = (_svgElement$parentEle2 = svgElement.parentElement) === null || _svgElement$parentEle2 === void 0 ? void 0 : _svgElement$parentEle2.querySelector('[data-truncated]');
    this.setupEventHandlers();
  }

  /**
   * Load and render graph from server
   */
  return _createClass(TreeRenderer, [{
    key: "loadGraph",
    value: function loadGraph(graphUrl) {
      var _this = this;
      var params = arguments.length > 1 && arguments[1] !== undefined ? arguments[1] : {};
      var url = new URL(graphUrl, window.location.origin);
      Object.keys(params).forEach(function (key) {
        url.searchParams.set(key, params[key]);
      });
      this.showLoading(true);
      fetch(url.toString()).then(function (response) {
        if (!response.ok) throw new Error("HTTP ".concat(response.status));
        return response.json();
      }).then(function (graph) {
        _this.currentGraph = graph;
        _this.renderGraph(graph);
        _this.showLoading(false);
      })["catch"](function (error) {
        // eslint-disable-next-line no-console
        console.error('Error loading graph:', error);
        _this.showLoading(false);
        _this.showError('Error loading tree');
      });
    }

    /**
     * Render graph to SVG
     */
  }, {
    key: "renderGraph",
    value: function renderGraph(graph) {
      if (!graph.nodes || graph.nodes.length === 0) {
        this.showError('No data available');
        return;
      }
      this.svg.innerHTML = '';

      // Group nodes by generation
      var nodesByGen = {};
      graph.nodes.forEach(function (node) {
        if (!nodesByGen[node.generation]) {
          nodesByGen[node.generation] = [];
        }
        nodesByGen[node.generation].push(node);
      });

      // Calculate positions
      var nodePositions = this.calculatePositions(nodesByGen);

      // Draw edges
      this.drawEdges(graph.edges, nodePositions);

      // Draw nodes
      this.drawNodes(graph.nodes, nodePositions);

      // Set viewBox
      this.setViewBox(nodePositions);
      this.showTruncatedNotice(Boolean(graph.meta && graph.meta.truncated));
    }

    /**
     * Calculate node positions
     */
  }, {
    key: "calculatePositions",
    value: function calculatePositions(nodesByGen) {
      var positions = {};
      var genSpacing = this.config.genSpacing;
      var siblingSpacing = this.config.siblingSpacing;
      Object.keys(nodesByGen).forEach(function (gen) {
        var generation = parseInt(gen, 10);
        var nodes = nodesByGen[gen];
        var y = -generation * genSpacing;
        var totalWidth = nodes.length * siblingSpacing;
        var xStart = (600 - totalWidth) / 2;
        nodes.forEach(function (node, index) {
          positions[node.id] = {
            x: xStart + index * siblingSpacing,
            y: y,
            node: node
          };
        });
      });
      return positions;
    }

    /**
     * Draw edges between nodes
     */
  }, {
    key: "drawEdges",
    value: function drawEdges(edges, nodePositions) {
      var _this2 = this;
      var nodeSize = this.config.nodeSize;
      edges.forEach(function (edge) {
        var fromPos = nodePositions[edge.from];
        var toPos = nodePositions[edge.to];
        if (!fromPos || !toPos) return;
        var line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', String(fromPos.x + nodeSize / 2));
        line.setAttribute('y1', String(fromPos.y + nodeSize / 2));
        line.setAttribute('x2', String(toPos.x + nodeSize / 2));
        line.setAttribute('y2', String(toPos.y + nodeSize / 2));
        line.setAttribute('class', 'itree-edge');
        _this2.svg.appendChild(line);
      });
    }

    /**
     * Draw nodes
     */
  }, {
    key: "drawNodes",
    value: function drawNodes(nodes, nodePositions) {
      var _this3 = this;
      var nodeSize = this.config.nodeSize;
      nodes.forEach(function (node) {
        var pos = nodePositions[node.id];
        if (!pos) return;
        var g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', 'itree-node');
        g.setAttribute('data-xref', node.id);

        // Draw rectangle
        var rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', String(pos.x));
        rect.setAttribute('y', String(pos.y));
        rect.setAttribute('width', String(nodeSize));
        rect.setAttribute('height', String(nodeSize));
        rect.setAttribute('fill', node.sex === 'F' ? '#ffcccc' : '#ccccff');
        rect.setAttribute('stroke', '#333');
        rect.setAttribute('stroke-width', '1');
        rect.setAttribute('rx', '4');
        g.appendChild(rect);

        // Draw text
        var text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', String(pos.x + nodeSize / 2));
        text.setAttribute('y', String(pos.y + nodeSize / 2));
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('dominant-baseline', 'middle');
        text.setAttribute('font-size', '10');
        text.textContent = node.label.substring(0, 20);
        g.appendChild(text);

        // Add click handler
        g.addEventListener('click', function () {
          if (node.url) {
            window.location.href = node.url;
          }
        });
        _this3.svg.appendChild(g);
      });
    }

    /**
     * Set SVG viewBox
     */
  }, {
    key: "setViewBox",
    value: function setViewBox(nodePositions) {
      var nodeSize = this.config.nodeSize;
      var positions = Object.values(nodePositions);
      if (positions.length === 0) {
        this.svg.setAttribute('viewBox', '0 0 600 600');
        return;
      }
      var minX = Math.min.apply(Math, _toConsumableArray(positions.map(function (p) {
        return p.x;
      })).concat([0]));
      var minY = Math.min.apply(Math, _toConsumableArray(positions.map(function (p) {
        return p.y;
      })).concat([0]));
      var maxX = Math.max.apply(Math, _toConsumableArray(positions.map(function (p) {
        return p.x + nodeSize;
      })).concat([600]));
      var maxY = Math.max.apply(Math, _toConsumableArray(positions.map(function (p) {
        return p.y + nodeSize;
      })).concat([600]));
      this.svg.setAttribute('viewBox', "".concat(minX, " ").concat(minY, " ").concat(maxX - minX, " ").concat(maxY - minY));
    }

    /**
     * Setup event handlers
     */
  }, {
    key: "setupEventHandlers",
    value: function setupEventHandlers() {
      var _this4 = this;
      // Zoom with mouse wheel
      this.svg.addEventListener('wheel', function (e) {
        e.preventDefault();
        var delta = e.deltaY > 0 ? 0.9 : 1.1;
        _this4.scale *= delta;
        _this4.scale = Math.max(0.5, Math.min(3, _this4.scale));
        _this4.updateTransform();
      });

      // Pan by dragging
      var dragging = false;
      var startX = 0;
      var startY = 0;
      var originPanX = 0;
      var originPanY = 0;
      this.svg.addEventListener('pointerdown', function (e) {
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        originPanX = _this4.panX;
        originPanY = _this4.panY;
        _this4.svg.setPointerCapture(e.pointerId);
        _this4.svg.classList.add('itree-dragging');
      });
      this.svg.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        _this4.panX = originPanX + (e.clientX - startX);
        _this4.panY = originPanY + (e.clientY - startY);
        _this4.updateTransform();
      });
      var stopDrag = function stopDrag() {
        dragging = false;
        _this4.svg.classList.remove('itree-dragging');
      };
      this.svg.addEventListener('pointerup', stopDrag);
      this.svg.addEventListener('pointerleave', stopDrag);
    }

    /**
     * Update SVG transform
     */
  }, {
    key: "updateTransform",
    value: function updateTransform() {
      this.svg.style.transform = "translate(".concat(this.panX, "px, ").concat(this.panY, "px) scale(").concat(this.scale, ")");
    }

    /**
     * Center on root
     */
  }, {
    key: "centerOnRoot",
    value: function centerOnRoot() {
      this.scale = 1;
      this.panX = 0;
      this.panY = 0;
      this.updateTransform();
    }

    /**
     * Show loading indicator
     */
  }, {
    key: "showLoading",
    value: function showLoading(show) {
      if (this.loading) {
        this.loading.style.display = show ? 'block' : 'none';
      }
    }

    /**
     * Show a notice that the graph was truncated by the node limit
     */
  }, {
    key: "showTruncatedNotice",
    value: function showTruncatedNotice(show) {
      if (this.truncatedNotice) {
        this.truncatedNotice.style.display = show ? 'block' : 'none';
      }
    }

    /**
     * Show error message
     */
  }, {
    key: "showError",
    value: function showError(message) {
      var text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      text.setAttribute('x', '10');
      text.setAttribute('y', '20');
      text.textContent = message;
      this.svg.appendChild(text);
    }
  }]);
}();


/***/ },

/***/ "./src/scss/improved-tree.scss"
/*!*************************************!*\
  !*** ./src/scss/improved-tree.scss ***!
  \*************************************/
(__unused_webpack_module, __webpack_exports__, __webpack_require__) {

__webpack_require__.r(__webpack_exports__);
// extracted by mini-css-extract-plugin


/***/ }

/******/ 	});
/************************************************************************/
/******/ 	// The module cache
/******/ 	const __webpack_module_cache__ = {};
/******/ 	
/******/ 	// The require function
/******/ 	function __webpack_require__(moduleId) {
/******/ 		// Check if module is in cache
/******/ 		const cachedModule = __webpack_module_cache__[moduleId];
/******/ 		if (cachedModule !== undefined) {
/******/ 			return cachedModule.exports;
/******/ 		}
/******/ 		// Create a new module (and put it into the cache)
/******/ 		const module = __webpack_module_cache__[moduleId] = {
/******/ 			// no module.id needed
/******/ 			// no module.loaded needed
/******/ 			exports: {}
/******/ 		};
/******/ 	
/******/ 		// Execute the module function
/******/ 		if (!(moduleId in __webpack_modules__)) {
/******/ 			delete __webpack_module_cache__[moduleId];
/******/ 			const e = new Error("Cannot find module '" + moduleId + "'");
/******/ 			e.code = 'MODULE_NOT_FOUND';
/******/ 			throw e;
/******/ 		}
/******/ 		__webpack_modules__[moduleId](module, module.exports, __webpack_require__);
/******/ 	
/******/ 		// Return the exports of the module
/******/ 		return module.exports;
/******/ 	}
/******/ 	
/************************************************************************/
/******/ 	/* webpack/runtime/define property getters */
/******/ 	(() => {
/******/ 		// define getter/value functions for harmony exports
/******/ 		__webpack_require__.d = (exports, definition) => {
/******/ 			if(Array.isArray(definition)) {
/******/ 				var i = 0;
/******/ 				while(i < definition.length) {
/******/ 					var key = definition[i++];
/******/ 					var binding = definition[i++];
/******/ 					if(!__webpack_require__.o(exports, key)) {
/******/ 						if(binding === 0) {
/******/ 							Object.defineProperty(exports, key, { enumerable: true, value: definition[i++] });
/******/ 						} else {
/******/ 							Object.defineProperty(exports, key, { enumerable: true, get: binding });
/******/ 						}
/******/ 					} else if(binding === 0) { i++; }
/******/ 				}
/******/ 			} else {
/******/ 				for(var key in definition) {
/******/ 					if(__webpack_require__.o(definition, key) && !__webpack_require__.o(exports, key)) {
/******/ 						Object.defineProperty(exports, key, { enumerable: true, get: definition[key] });
/******/ 					}
/******/ 				}
/******/ 			}
/******/ 		};
/******/ 	})();
/******/ 	
/******/ 	/* webpack/runtime/hasOwnProperty shorthand */
/******/ 	(() => {
/******/ 		__webpack_require__.o = (obj, prop) => (Object.prototype.hasOwnProperty.call(obj, prop))
/******/ 	})();
/******/ 	
/******/ 	/* webpack/runtime/make namespace object */
/******/ 	(() => {
/******/ 		// define __esModule on exports
/******/ 		__webpack_require__.r = (exports) => {
/******/ 			if(Symbol.toStringTag) {
/******/ 				Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
/******/ 			}
/******/ 			Object.defineProperty(exports, '__esModule', { value: true });
/******/ 		};
/******/ 	})();
/******/ 	
/************************************************************************/
let __webpack_exports__ = {};
// This entry needs to be wrapped in an IIFE because it needs to be isolated against other modules in the chunk.
(() => {
/*!*********************************!*\
  !*** ./src/js/improved-tree.js ***!
  \*********************************/
__webpack_require__.r(__webpack_exports__);
/* harmony import */ var _scss_improved_tree_scss__WEBPACK_IMPORTED_MODULE_0__ = __webpack_require__(/*! ../scss/improved-tree.scss */ "./src/scss/improved-tree.scss");
/* harmony import */ var _TreeRenderer__WEBPACK_IMPORTED_MODULE_1__ = __webpack_require__(/*! ./TreeRenderer */ "./src/js/TreeRenderer.js");
/**
 * Improved Tree Module - Main Entry Point
 * Webpack entry point for all JavaScript and CSS
 */



function initContainer(container) {
  if (container.hasAttribute('data-itree-initialized')) {
    return;
  }
  var graphUrl = container.dataset.graphUrl || '';
  var svgElement = container.querySelector('svg');
  var centerBtn = container.querySelector('.itree-center-btn');
  if (!svgElement || !graphUrl) {
    return;
  }
  var renderer = new _TreeRenderer__WEBPACK_IMPORTED_MODULE_1__["default"](svgElement);
  renderer.loadGraph(graphUrl);
  container.setAttribute('data-itree-initialized', '1');
  if (centerBtn) {
    centerBtn.addEventListener('click', function () {
      renderer.centerOnRoot();
    });
  }
}
function initAllContainers() {
  var root = arguments.length > 0 && arguments[0] !== undefined ? arguments[0] : document;
  root.querySelectorAll('[data-improved-tree]:not([data-itree-initialized])').forEach(initContainer);
}
function observeAjaxTabs() {
  var tabRoot = document.getElementById('individual-tabs');
  if (!tabRoot || tabRoot.hasAttribute('data-itree-observer')) {
    return;
  }
  tabRoot.setAttribute('data-itree-observer', '1');
  var observer = new MutationObserver(function () {
    initAllContainers(tabRoot);
  });
  observer.observe(tabRoot, {
    childList: true,
    subtree: true
  });
  initAllContainers(tabRoot);
}
function onReady(callback) {
  if (document.readyState !== 'loading') {
    callback();
  } else {
    document.addEventListener('DOMContentLoaded', callback);
  }
}

// Export for global access
window.ImprovedTree = {
  TreeRenderer: _TreeRenderer__WEBPACK_IMPORTED_MODULE_1__["default"],
  /**
   * Initialize tree visualization
   */
  init: function init(graphUrl, svgElement) {
    var options = arguments.length > 2 && arguments[2] !== undefined ? arguments[2] : {};
    var renderer = new _TreeRenderer__WEBPACK_IMPORTED_MODULE_1__["default"](svgElement, options);
    renderer.loadGraph(graphUrl);
    return renderer;
  },
  initAllContainers: initAllContainers
};
onReady(function () {
  initAllContainers();
  observeAjaxTabs();
});
})();

/******/ })()
;
//# sourceMappingURL=data:application/json;charset=utf-8;base64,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QUM1QixPQUFPdUgsUUFBUTtFQUNqQixDQUFDO0VBRURDLGlCQUFpQixFQUFqQkE7QUFDRixDQUFDO0FBRURXLE9BQU8sQ0FBQyxZQUFNO0VBQ1pYLGlCQUFpQixDQUFDLENBQUM7RUFDbkJHLGVBQWUsQ0FBQyxDQUFDO0FBQ25CLENBQUMsQ0FBQyxDIiwic291cmNlcyI6WyJ3ZWJwYWNrOi8vLy4vc3JjL2pzL1RyZWVSZW5kZXJlci5qcyIsIndlYnBhY2s6Ly8vLi9zcmMvc2Nzcy9pbXByb3ZlZC10cmVlLnNjc3M/Y2ZlMSIsIndlYnBhY2s6Ly8vd2VicGFjay9ib290c3RyYXAiLCJ3ZWJwYWNrOi8vL3dlYnBhY2svcnVudGltZS9kZWZpbmUgcHJvcGVydHkgZ2V0dGVycyIsIndlYnBhY2s6Ly8vd2VicGFjay9ydW50aW1lL2hhc093blByb3BlcnR5IHNob3J0aGFuZCIsIndlYnBhY2s6Ly8vd2VicGFjay9ydW50aW1lL21ha2UgbmFtZXNwYWNlIG9iamVjdCIsIndlYnBhY2s6Ly8vLi9zcmMvanMvaW1wcm92ZWQtdHJlZS5qcyJdLCJzb3VyY2VzQ29udGVudCI6WyIvKipcbiAqIFRyZWVSZW5kZXJlciAtIEhhbmRsZXMgU1ZHIHJlbmRlcmluZyBhbmQgaW50ZXJhY3Rpb25cbiAqL1xuXG5leHBvcnQgZGVmYXVsdCBjbGFzcyBUcmVlUmVuZGVyZXIge1xuICBjb25zdHJ1Y3RvcihzdmdFbGVtZW50LCBvcHRpb25zID0ge30pIHtcbiAgICB0aGlzLnN2ZyA9IHN2Z0VsZW1lbnQ7XG4gICAgdGhpcy5jb25maWcgPSB7XG4gICAgICBub2RlU2l6ZTogb3B0aW9ucy5ub2RlU2l6ZSB8fCAxMDAsXG4gICAgICBnZW5TcGFjaW5nOiBvcHRpb25zLmdlblNwYWNpbmcgfHwgMTUwLFxuICAgICAgc2libGluZ1NwYWNpbmc6IG9wdGlvbnMuc2libGluZ1NwYWNpbmcgfHwgMTIwLFxuICAgICAgLi4ub3B0aW9ucyxcbiAgICB9O1xuXG4gICAgdGhpcy5zY2FsZSA9IDE7XG4gICAgdGhpcy5wYW5YID0gMDtcbiAgICB0aGlzLnBhblkgPSAwO1xuICAgIHRoaXMuY3VycmVudEdyYXBoID0gbnVsbDtcbiAgICB0aGlzLmxvYWRpbmcgPSBzdmdFbGVtZW50LnBhcmVudEVsZW1lbnQ/LnF1ZXJ5U2VsZWN0b3IoJ1tkYXRhLWxvYWRpbmddJyk7XG4gICAgdGhpcy50cnVuY2F0ZWROb3RpY2UgPSBzdmdFbGVtZW50LnBhcmVudEVsZW1lbnQ/LnF1ZXJ5U2VsZWN0b3IoJ1tkYXRhLXRydW5jYXRlZF0nKTtcblxuICAgIHRoaXMuc2V0dXBFdmVudEhhbmRsZXJzKCk7XG4gIH1cblxuICAvKipcbiAgICogTG9hZCBhbmQgcmVuZGVyIGdyYXBoIGZyb20gc2VydmVyXG4gICAqL1xuICBsb2FkR3JhcGgoZ3JhcGhVcmwsIHBhcmFtcyA9IHt9KSB7XG4gICAgY29uc3QgdXJsID0gbmV3IFVSTChncmFwaFVybCwgd2luZG93LmxvY2F0aW9uLm9yaWdpbik7XG4gICAgT2JqZWN0LmtleXMocGFyYW1zKS5mb3JFYWNoKChrZXkpID0+IHtcbiAgICAgIHVybC5zZWFyY2hQYXJhbXMuc2V0KGtleSwgcGFyYW1zW2tleV0pO1xuICAgIH0pO1xuXG4gICAgdGhpcy5zaG93TG9hZGluZyh0cnVlKTtcblxuICAgIGZldGNoKHVybC50b1N0cmluZygpKVxuICAgICAgLnRoZW4oKHJlc3BvbnNlKSA9PiB7XG4gICAgICAgIGlmICghcmVzcG9uc2Uub2spIHRocm93IG5ldyBFcnJvcihgSFRUUCAke3Jlc3BvbnNlLnN0YXR1c31gKTtcbiAgICAgICAgcmV0dXJuIHJlc3BvbnNlLmpzb24oKTtcbiAgICAgIH0pXG4gICAgICAudGhlbigoZ3JhcGgpID0+IHtcbiAgICAgICAgdGhpcy5jdXJyZW50R3JhcGggPSBncmFwaDtcbiAgICAgICAgdGhpcy5yZW5kZXJHcmFwaChncmFwaCk7XG4gICAgICAgIHRoaXMuc2hvd0xvYWRpbmcoZmFsc2UpO1xuICAgICAgfSlcbiAgICAgIC5jYXRjaCgoZXJyb3IpID0+IHtcbiAgICAgICAgLy8gZXNsaW50LWRpc2FibGUtbmV4dC1saW5lIG5vLWNvbnNvbGVcbiAgICAgICAgY29uc29sZS5lcnJvcignRXJyb3IgbG9hZGluZyBncmFwaDonLCBlcnJvcik7XG4gICAgICAgIHRoaXMuc2hvd0xvYWRpbmcoZmFsc2UpO1xuICAgICAgICB0aGlzLnNob3dFcnJvcignRXJyb3IgbG9hZGluZyB0cmVlJyk7XG4gICAgICB9KTtcbiAgfVxuXG4gIC8qKlxuICAgKiBSZW5kZXIgZ3JhcGggdG8gU1ZHXG4gICAqL1xuICByZW5kZXJHcmFwaChncmFwaCkge1xuICAgIGlmICghZ3JhcGgubm9kZXMgfHwgZ3JhcGgubm9kZXMubGVuZ3RoID09PSAwKSB7XG4gICAgICB0aGlzLnNob3dFcnJvcignTm8gZGF0YSBhdmFpbGFibGUnKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICB0aGlzLnN2Zy5pbm5lckhUTUwgPSAnJztcblxuICAgIC8vIEdyb3VwIG5vZGVzIGJ5IGdlbmVyYXRpb25cbiAgICBjb25zdCBub2Rlc0J5R2VuID0ge307XG4gICAgZ3JhcGgubm9kZXMuZm9yRWFjaCgobm9kZSkgPT4ge1xuICAgICAgaWYgKCFub2Rlc0J5R2VuW25vZGUuZ2VuZXJhdGlvbl0pIHtcbiAgICAgICAgbm9kZXNCeUdlbltub2RlLmdlbmVyYXRpb25dID0gW107XG4gICAgICB9XG4gICAgICBub2Rlc0J5R2VuW25vZGUuZ2VuZXJhdGlvbl0ucHVzaChub2RlKTtcbiAgICB9KTtcblxuICAgIC8vIENhbGN1bGF0ZSBwb3NpdGlvbnNcbiAgICBjb25zdCBub2RlUG9zaXRpb25zID0gdGhpcy5jYWxjdWxhdGVQb3NpdGlvbnMobm9kZXNCeUdlbik7XG5cbiAgICAvLyBEcmF3IGVkZ2VzXG4gICAgdGhpcy5kcmF3RWRnZXMoZ3JhcGguZWRnZXMsIG5vZGVQb3NpdGlvbnMpO1xuXG4gICAgLy8gRHJhdyBub2Rlc1xuICAgIHRoaXMuZHJhd05vZGVzKGdyYXBoLm5vZGVzLCBub2RlUG9zaXRpb25zKTtcblxuICAgIC8vIFNldCB2aWV3Qm94XG4gICAgdGhpcy5zZXRWaWV3Qm94KG5vZGVQb3NpdGlvbnMpO1xuXG4gICAgdGhpcy5zaG93VHJ1bmNhdGVkTm90aWNlKEJvb2xlYW4oZ3JhcGgubWV0YSAmJiBncmFwaC5tZXRhLnRydW5jYXRlZCkpO1xuICB9XG5cbiAgLyoqXG4gICAqIENhbGN1bGF0ZSBub2RlIHBvc2l0aW9uc1xuICAgKi9cbiAgY2FsY3VsYXRlUG9zaXRpb25zKG5vZGVzQnlHZW4pIHtcbiAgICBjb25zdCBwb3NpdGlvbnMgPSB7fTtcbiAgICBjb25zdCB7IGdlblNwYWNpbmcgfSA9IHRoaXMuY29uZmlnO1xuICAgIGNvbnN0IHsgc2libGluZ1NwYWNpbmcgfSA9IHRoaXMuY29uZmlnO1xuXG4gICAgT2JqZWN0LmtleXMobm9kZXNCeUdlbikuZm9yRWFjaCgoZ2VuKSA9PiB7XG4gICAgICBjb25zdCBnZW5lcmF0aW9uID0gcGFyc2VJbnQoZ2VuLCAxMCk7XG4gICAgICBjb25zdCBub2RlcyA9IG5vZGVzQnlHZW5bZ2VuXTtcbiAgICAgIGNvbnN0IHkgPSAtZ2VuZXJhdGlvbiAqIGdlblNwYWNpbmc7XG4gICAgICBjb25zdCB0b3RhbFdpZHRoID0gbm9kZXMubGVuZ3RoICogc2libGluZ1NwYWNpbmc7XG4gICAgICBjb25zdCB4U3RhcnQgPSAoNjAwIC0gdG90YWxXaWR0aCkgLyAyO1xuXG4gICAgICBub2Rlcy5mb3JFYWNoKChub2RlLCBpbmRleCkgPT4ge1xuICAgICAgICBwb3NpdGlvbnNbbm9kZS5pZF0gPSB7XG4gICAgICAgICAgeDogeFN0YXJ0ICsgKGluZGV4ICogc2libGluZ1NwYWNpbmcpLFxuICAgICAgICAgIHksXG4gICAgICAgICAgbm9kZSxcbiAgICAgICAgfTtcbiAgICAgIH0pO1xuICAgIH0pO1xuXG4gICAgcmV0dXJuIHBvc2l0aW9ucztcbiAgfVxuXG4gIC8qKlxuICAgKiBEcmF3IGVkZ2VzIGJldHdlZW4gbm9kZXNcbiAgICovXG4gIGRyYXdFZGdlcyhlZGdlcywgbm9kZVBvc2l0aW9ucykge1xuICAgIGNvbnN0IHsgbm9kZVNpemUgfSA9IHRoaXMuY29uZmlnO1xuXG4gICAgZWRnZXMuZm9yRWFjaCgoZWRnZSkgPT4ge1xuICAgICAgY29uc3QgZnJvbVBvcyA9IG5vZGVQb3NpdGlvbnNbZWRnZS5mcm9tXTtcbiAgICAgIGNvbnN0IHRvUG9zID0gbm9kZVBvc2l0aW9uc1tlZGdlLnRvXTtcblxuICAgICAgaWYgKCFmcm9tUG9zIHx8ICF0b1BvcykgcmV0dXJuO1xuXG4gICAgICBjb25zdCBsaW5lID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudE5TKCdodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZycsICdsaW5lJyk7XG4gICAgICBsaW5lLnNldEF0dHJpYnV0ZSgneDEnLCBTdHJpbmcoZnJvbVBvcy54ICsgKG5vZGVTaXplIC8gMikpKTtcbiAgICAgIGxpbmUuc2V0QXR0cmlidXRlKCd5MScsIFN0cmluZyhmcm9tUG9zLnkgKyAobm9kZVNpemUgLyAyKSkpO1xuICAgICAgbGluZS5zZXRBdHRyaWJ1dGUoJ3gyJywgU3RyaW5nKHRvUG9zLnggKyAobm9kZVNpemUgLyAyKSkpO1xuICAgICAgbGluZS5zZXRBdHRyaWJ1dGUoJ3kyJywgU3RyaW5nKHRvUG9zLnkgKyAobm9kZVNpemUgLyAyKSkpO1xuICAgICAgbGluZS5zZXRBdHRyaWJ1dGUoJ2NsYXNzJywgJ2l0cmVlLWVkZ2UnKTtcblxuICAgICAgdGhpcy5zdmcuYXBwZW5kQ2hpbGQobGluZSk7XG4gICAgfSk7XG4gIH1cblxuICAvKipcbiAgICogRHJhdyBub2Rlc1xuICAgKi9cbiAgZHJhd05vZGVzKG5vZGVzLCBub2RlUG9zaXRpb25zKSB7XG4gICAgY29uc3QgeyBub2RlU2l6ZSB9ID0gdGhpcy5jb25maWc7XG5cbiAgICBub2Rlcy5mb3JFYWNoKChub2RlKSA9PiB7XG4gICAgICBjb25zdCBwb3MgPSBub2RlUG9zaXRpb25zW25vZGUuaWRdO1xuICAgICAgaWYgKCFwb3MpIHJldHVybjtcblxuICAgICAgY29uc3QgZyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnROUygnaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnLCAnZycpO1xuICAgICAgZy5zZXRBdHRyaWJ1dGUoJ2NsYXNzJywgJ2l0cmVlLW5vZGUnKTtcbiAgICAgIGcuc2V0QXR0cmlidXRlKCdkYXRhLXhyZWYnLCBub2RlLmlkKTtcblxuICAgICAgLy8gRHJhdyByZWN0YW5nbGVcbiAgICAgIGNvbnN0IHJlY3QgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50TlMoJ2h0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnJywgJ3JlY3QnKTtcbiAgICAgIHJlY3Quc2V0QXR0cmlidXRlKCd4JywgU3RyaW5nKHBvcy54KSk7XG4gICAgICByZWN0LnNldEF0dHJpYnV0ZSgneScsIFN0cmluZyhwb3MueSkpO1xuICAgICAgcmVjdC5zZXRBdHRyaWJ1dGUoJ3dpZHRoJywgU3RyaW5nKG5vZGVTaXplKSk7XG4gICAgICByZWN0LnNldEF0dHJpYnV0ZSgnaGVpZ2h0JywgU3RyaW5nKG5vZGVTaXplKSk7XG4gICAgICByZWN0LnNldEF0dHJpYnV0ZSgnZmlsbCcsIG5vZGUuc2V4ID09PSAnRicgPyAnI2ZmY2NjYycgOiAnI2NjY2NmZicpO1xuICAgICAgcmVjdC5zZXRBdHRyaWJ1dGUoJ3N0cm9rZScsICcjMzMzJyk7XG4gICAgICByZWN0LnNldEF0dHJpYnV0ZSgnc3Ryb2tlLXdpZHRoJywgJzEnKTtcbiAgICAgIHJlY3Quc2V0QXR0cmlidXRlKCdyeCcsICc0Jyk7XG4gICAgICBnLmFwcGVuZENoaWxkKHJlY3QpO1xuXG4gICAgICAvLyBEcmF3IHRleHRcbiAgICAgIGNvbnN0IHRleHQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50TlMoJ2h0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnJywgJ3RleHQnKTtcbiAgICAgIHRleHQuc2V0QXR0cmlidXRlKCd4JywgU3RyaW5nKHBvcy54ICsgKG5vZGVTaXplIC8gMikpKTtcbiAgICAgIHRleHQuc2V0QXR0cmlidXRlKCd5JywgU3RyaW5nKHBvcy55ICsgKG5vZGVTaXplIC8gMikpKTtcbiAgICAgIHRleHQuc2V0QXR0cmlidXRlKCd0ZXh0LWFuY2hvcicsICdtaWRkbGUnKTtcbiAgICAgIHRleHQuc2V0QXR0cmlidXRlKCdkb21pbmFudC1iYXNlbGluZScsICdtaWRkbGUnKTtcbiAgICAgIHRleHQuc2V0QXR0cmlidXRlKCdmb250LXNpemUnLCAnMTAnKTtcbiAgICAgIHRleHQudGV4dENvbnRlbnQgPSBub2RlLmxhYmVsLnN1YnN0cmluZygwLCAyMCk7XG4gICAgICBnLmFwcGVuZENoaWxkKHRleHQpO1xuXG4gICAgICAvLyBBZGQgY2xpY2sgaGFuZGxlclxuICAgICAgZy5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgICAgaWYgKG5vZGUudXJsKSB7XG4gICAgICAgICAgd2luZG93LmxvY2F0aW9uLmhyZWYgPSBub2RlLnVybDtcbiAgICAgICAgfVxuICAgICAgfSk7XG5cbiAgICAgIHRoaXMuc3ZnLmFwcGVuZENoaWxkKGcpO1xuICAgIH0pO1xuICB9XG5cbiAgLyoqXG4gICAqIFNldCBTVkcgdmlld0JveFxuICAgKi9cbiAgc2V0Vmlld0JveChub2RlUG9zaXRpb25zKSB7XG4gICAgY29uc3QgeyBub2RlU2l6ZSB9ID0gdGhpcy5jb25maWc7XG4gICAgY29uc3QgcG9zaXRpb25zID0gT2JqZWN0LnZhbHVlcyhub2RlUG9zaXRpb25zKTtcblxuICAgIGlmIChwb3NpdGlvbnMubGVuZ3RoID09PSAwKSB7XG4gICAgICB0aGlzLnN2Zy5zZXRBdHRyaWJ1dGUoJ3ZpZXdCb3gnLCAnMCAwIDYwMCA2MDAnKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCBtaW5YID0gTWF0aC5taW4oLi4ucG9zaXRpb25zLm1hcCgocCkgPT4gcC54KSwgMCk7XG4gICAgY29uc3QgbWluWSA9IE1hdGgubWluKC4uLnBvc2l0aW9ucy5tYXAoKHApID0+IHAueSksIDApO1xuICAgIGNvbnN0IG1heFggPSBNYXRoLm1heCguLi5wb3NpdGlvbnMubWFwKChwKSA9PiBwLnggKyBub2RlU2l6ZSksIDYwMCk7XG4gICAgY29uc3QgbWF4WSA9IE1hdGgubWF4KC4uLnBvc2l0aW9ucy5tYXAoKHApID0+IHAueSArIG5vZGVTaXplKSwgNjAwKTtcblxuICAgIHRoaXMuc3ZnLnNldEF0dHJpYnV0ZSgndmlld0JveCcsIGAke21pblh9ICR7bWluWX0gJHttYXhYIC0gbWluWH0gJHttYXhZIC0gbWluWX1gKTtcbiAgfVxuXG4gIC8qKlxuICAgKiBTZXR1cCBldmVudCBoYW5kbGVyc1xuICAgKi9cbiAgc2V0dXBFdmVudEhhbmRsZXJzKCkge1xuICAgIC8vIFpvb20gd2l0aCBtb3VzZSB3aGVlbFxuICAgIHRoaXMuc3ZnLmFkZEV2ZW50TGlzdGVuZXIoJ3doZWVsJywgKGUpID0+IHtcbiAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgIGNvbnN0IGRlbHRhID0gZS5kZWx0YVkgPiAwID8gMC45IDogMS4xO1xuICAgICAgdGhpcy5zY2FsZSAqPSBkZWx0YTtcbiAgICAgIHRoaXMuc2NhbGUgPSBNYXRoLm1heCgwLjUsIE1hdGgubWluKDMsIHRoaXMuc2NhbGUpKTtcbiAgICAgIHRoaXMudXBkYXRlVHJhbnNmb3JtKCk7XG4gICAgfSk7XG5cbiAgICAvLyBQYW4gYnkgZHJhZ2dpbmdcbiAgICBsZXQgZHJhZ2dpbmcgPSBmYWxzZTtcbiAgICBsZXQgc3RhcnRYID0gMDtcbiAgICBsZXQgc3RhcnRZID0gMDtcbiAgICBsZXQgb3JpZ2luUGFuWCA9IDA7XG4gICAgbGV0IG9yaWdpblBhblkgPSAwO1xuXG4gICAgdGhpcy5zdmcuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCAoZSkgPT4ge1xuICAgICAgZHJhZ2dpbmcgPSB0cnVlO1xuICAgICAgc3RhcnRYID0gZS5jbGllbnRYO1xuICAgICAgc3RhcnRZID0gZS5jbGllbnRZO1xuICAgICAgb3JpZ2luUGFuWCA9IHRoaXMucGFuWDtcbiAgICAgIG9yaWdpblBhblkgPSB0aGlzLnBhblk7XG4gICAgICB0aGlzLnN2Zy5zZXRQb2ludGVyQ2FwdHVyZShlLnBvaW50ZXJJZCk7XG4gICAgICB0aGlzLnN2Zy5jbGFzc0xpc3QuYWRkKCdpdHJlZS1kcmFnZ2luZycpO1xuICAgIH0pO1xuXG4gICAgdGhpcy5zdmcuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcm1vdmUnLCAoZSkgPT4ge1xuICAgICAgaWYgKCFkcmFnZ2luZykgcmV0dXJuO1xuICAgICAgdGhpcy5wYW5YID0gb3JpZ2luUGFuWCArIChlLmNsaWVudFggLSBzdGFydFgpO1xuICAgICAgdGhpcy5wYW5ZID0gb3JpZ2luUGFuWSArIChlLmNsaWVudFkgLSBzdGFydFkpO1xuICAgICAgdGhpcy51cGRhdGVUcmFuc2Zvcm0oKTtcbiAgICB9KTtcblxuICAgIGNvbnN0IHN0b3BEcmFnID0gKCkgPT4ge1xuICAgICAgZHJhZ2dpbmcgPSBmYWxzZTtcbiAgICAgIHRoaXMuc3ZnLmNsYXNzTGlzdC5yZW1vdmUoJ2l0cmVlLWRyYWdnaW5nJyk7XG4gICAgfTtcblxuICAgIHRoaXMuc3ZnLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJ1cCcsIHN0b3BEcmFnKTtcbiAgICB0aGlzLnN2Zy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVybGVhdmUnLCBzdG9wRHJhZyk7XG4gIH1cblxuICAvKipcbiAgICogVXBkYXRlIFNWRyB0cmFuc2Zvcm1cbiAgICovXG4gIHVwZGF0ZVRyYW5zZm9ybSgpIHtcbiAgICB0aGlzLnN2Zy5zdHlsZS50cmFuc2Zvcm0gPSBgdHJhbnNsYXRlKCR7dGhpcy5wYW5YfXB4LCAke3RoaXMucGFuWX1weCkgc2NhbGUoJHt0aGlzLnNjYWxlfSlgO1xuICB9XG5cbiAgLyoqXG4gICAqIENlbnRlciBvbiByb290XG4gICAqL1xuICBjZW50ZXJPblJvb3QoKSB7XG4gICAgdGhpcy5zY2FsZSA9IDE7XG4gICAgdGhpcy5wYW5YID0gMDtcbiAgICB0aGlzLnBhblkgPSAwO1xuICAgIHRoaXMudXBkYXRlVHJhbnNmb3JtKCk7XG4gIH1cblxuICAvKipcbiAgICogU2hvdyBsb2FkaW5nIGluZGljYXRvclxuICAgKi9cbiAgc2hvd0xvYWRpbmcoc2hvdykge1xuICAgIGlmICh0aGlzLmxvYWRpbmcpIHtcbiAgICAgIHRoaXMubG9hZGluZy5zdHlsZS5kaXNwbGF5ID0gc2hvdyA/ICdibG9jaycgOiAnbm9uZSc7XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFNob3cgYSBub3RpY2UgdGhhdCB0aGUgZ3JhcGggd2FzIHRydW5jYXRlZCBieSB0aGUgbm9kZSBsaW1pdFxuICAgKi9cbiAgc2hvd1RydW5jYXRlZE5vdGljZShzaG93KSB7XG4gICAgaWYgKHRoaXMudHJ1bmNhdGVkTm90aWNlKSB7XG4gICAgICB0aGlzLnRydW5jYXRlZE5vdGljZS5zdHlsZS5kaXNwbGF5ID0gc2hvdyA/ICdibG9jaycgOiAnbm9uZSc7XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFNob3cgZXJyb3IgbWVzc2FnZVxuICAgKi9cbiAgc2hvd0Vycm9yKG1lc3NhZ2UpIHtcbiAgICBjb25zdCB0ZXh0ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudE5TKCdodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZycsICd0ZXh0Jyk7XG4gICAgdGV4dC5zZXRBdHRyaWJ1dGUoJ3gnLCAnMTAnKTtcbiAgICB0ZXh0LnNldEF0dHJpYnV0ZSgneScsICcyMCcpO1xuICAgIHRleHQudGV4dENvbnRlbnQgPSBtZXNzYWdlO1xuICAgIHRoaXMuc3ZnLmFwcGVuZENoaWxkKHRleHQpO1xuICB9XG59XG4iLCIvLyBleHRyYWN0ZWQgYnkgbWluaS1jc3MtZXh0cmFjdC1wbHVnaW5cbmV4cG9ydCB7fTsiLCIvLyBUaGUgbW9kdWxlIGNhY2hlXG5jb25zdCBfX3dlYnBhY2tfbW9kdWxlX2NhY2hlX18gPSB7fTtcblxuLy8gVGhlIHJlcXVpcmUgZnVuY3Rpb25cbmZ1bmN0aW9uIF9fd2VicGFja19yZXF1aXJlX18obW9kdWxlSWQpIHtcblx0Ly8gQ2hlY2sgaWYgbW9kdWxlIGlzIGluIGNhY2hlXG5cdGNvbnN0IGNhY2hlZE1vZHVsZSA9IF9fd2VicGFja19tb2R1bGVfY2FjaGVfX1ttb2R1bGVJZF07XG5cdGlmIChjYWNoZWRNb2R1bGUgIT09IHVuZGVmaW5lZCkge1xuXHRcdHJldHVybiBjYWNoZWRNb2R1bGUuZXhwb3J0cztcblx0fVxuXHQvLyBDcmVhdGUgYSBuZXcgbW9kdWxlIChhbmQgcHV0IGl0IGludG8gdGhlIGNhY2hlKVxuXHRjb25zdCBtb2R1bGUgPSBfX3dlYnBhY2tfbW9kdWxlX2NhY2hlX19bbW9kdWxlSWRdID0ge1xuXHRcdC8vIG5vIG1vZHVsZS5pZCBuZWVkZWRcblx0XHQvLyBubyBtb2R1bGUubG9hZGVkIG5lZWRlZFxuXHRcdGV4cG9ydHM6IHt9XG5cdH07XG5cblx0Ly8gRXhlY3V0ZSB0aGUgbW9kdWxlIGZ1bmN0aW9uXG5cdGlmICghKG1vZHVsZUlkIGluIF9fd2VicGFja19tb2R1bGVzX18pKSB7XG5cdFx0ZGVsZXRlIF9fd2VicGFja19tb2R1bGVfY2FjaGVfX1ttb2R1bGVJZF07XG5cdFx0Y29uc3QgZSA9IG5ldyBFcnJvcihcIkNhbm5vdCBmaW5kIG1vZHVsZSAnXCIgKyBtb2R1bGVJZCArIFwiJ1wiKTtcblx0XHRlLmNvZGUgPSAnTU9EVUxFX05PVF9GT1VORCc7XG5cdFx0dGhyb3cgZTtcblx0fVxuXHRfX3dlYnBhY2tfbW9kdWxlc19fW21vZHVsZUlkXShtb2R1bGUsIG1vZHVsZS5leHBvcnRzLCBfX3dlYnBhY2tfcmVxdWlyZV9fKTtcblxuXHQvLyBSZXR1cm4gdGhlIGV4cG9ydHMgb2YgdGhlIG1vZHVsZVxuXHRyZXR1cm4gbW9kdWxlLmV4cG9ydHM7XG59XG5cbiIsIi8vIGRlZmluZSBnZXR0ZXIvdmFsdWUgZnVuY3Rpb25zIGZvciBoYXJtb255IGV4cG9ydHNcbl9fd2VicGFja19yZXF1aXJlX18uZCA9IChleHBvcnRzLCBkZWZpbml0aW9uKSA9PiB7XG5cdGlmKEFycmF5LmlzQXJyYXkoZGVmaW5pdGlvbikpIHtcblx0XHR2YXIgaSA9IDA7XG5cdFx0d2hpbGUoaSA8IGRlZmluaXRpb24ubGVuZ3RoKSB7XG5cdFx0XHR2YXIga2V5ID0gZGVmaW5pdGlvbltpKytdO1xuXHRcdFx0dmFyIGJpbmRpbmcgPSBkZWZpbml0aW9uW2krK107XG5cdFx0XHRpZighX193ZWJwYWNrX3JlcXVpcmVfXy5vKGV4cG9ydHMsIGtleSkpIHtcblx0XHRcdFx0aWYoYmluZGluZyA9PT0gMCkge1xuXHRcdFx0XHRcdE9iamVjdC5kZWZpbmVQcm9wZXJ0eShleHBvcnRzLCBrZXksIHsgZW51bWVyYWJsZTogdHJ1ZSwgdmFsdWU6IGRlZmluaXRpb25baSsrXSB9KTtcblx0XHRcdFx0fSBlbHNlIHtcblx0XHRcdFx0XHRPYmplY3QuZGVmaW5lUHJvcGVydHkoZXhwb3J0cywga2V5LCB7IGVudW1lcmFibGU6IHRydWUsIGdldDogYmluZGluZyB9KTtcblx0XHRcdFx0fVxuXHRcdFx0fSBlbHNlIGlmKGJpbmRpbmcgPT09IDApIHsgaSsrOyB9XG5cdFx0fVxuXHR9IGVsc2Uge1xuXHRcdGZvcih2YXIga2V5IGluIGRlZmluaXRpb24pIHtcblx0XHRcdGlmKF9fd2VicGFja19yZXF1aXJlX18ubyhkZWZpbml0aW9uLCBrZXkpICYmICFfX3dlYnBhY2tfcmVxdWlyZV9fLm8oZXhwb3J0cywga2V5KSkge1xuXHRcdFx0XHRPYmplY3QuZGVmaW5lUHJvcGVydHkoZXhwb3J0cywga2V5LCB7IGVudW1lcmFibGU6IHRydWUsIGdldDogZGVmaW5pdGlvbltrZXldIH0pO1xuXHRcdFx0fVxuXHRcdH1cblx0fVxufTsiLCJfX3dlYnBhY2tfcmVxdWlyZV9fLm8gPSAob2JqLCBwcm9wKSA9PiAoT2JqZWN0LnByb3RvdHlwZS5oYXNPd25Qcm9wZXJ0eS5jYWxsKG9iaiwgcHJvcCkpIiwiLy8gZGVmaW5lIF9fZXNNb2R1bGUgb24gZXhwb3J0c1xuX193ZWJwYWNrX3JlcXVpcmVfXy5yID0gKGV4cG9ydHMpID0+IHtcblx0aWYoU3ltYm9sLnRvU3RyaW5nVGFnKSB7XG5cdFx0T2JqZWN0LmRlZmluZVByb3BlcnR5KGV4cG9ydHMsIFN5bWJvbC50b1N0cmluZ1RhZywgeyB2YWx1ZTogJ01vZHVsZScgfSk7XG5cdH1cblx0T2JqZWN0LmRlZmluZVByb3BlcnR5KGV4cG9ydHMsICdfX2VzTW9kdWxlJywgeyB2YWx1ZTogdHJ1ZSB9KTtcbn07IiwiLyoqXG4gKiBJbXByb3ZlZCBUcmVlIE1vZHVsZSAtIE1haW4gRW50cnkgUG9pbnRcbiAqIFdlYnBhY2sgZW50cnkgcG9pbnQgZm9yIGFsbCBKYXZhU2NyaXB0IGFuZCBDU1NcbiAqL1xuXG5pbXBvcnQgJy4uL3Njc3MvaW1wcm92ZWQtdHJlZS5zY3NzJztcbmltcG9ydCBUcmVlUmVuZGVyZXIgZnJvbSAnLi9UcmVlUmVuZGVyZXInO1xuXG5mdW5jdGlvbiBpbml0Q29udGFpbmVyKGNvbnRhaW5lcikge1xuICBpZiAoY29udGFpbmVyLmhhc0F0dHJpYnV0ZSgnZGF0YS1pdHJlZS1pbml0aWFsaXplZCcpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgZ3JhcGhVcmwgPSBjb250YWluZXIuZGF0YXNldC5ncmFwaFVybCB8fCAnJztcbiAgY29uc3Qgc3ZnRWxlbWVudCA9IGNvbnRhaW5lci5xdWVyeVNlbGVjdG9yKCdzdmcnKTtcbiAgY29uc3QgY2VudGVyQnRuID0gY29udGFpbmVyLnF1ZXJ5U2VsZWN0b3IoJy5pdHJlZS1jZW50ZXItYnRuJyk7XG5cbiAgaWYgKCFzdmdFbGVtZW50IHx8ICFncmFwaFVybCkge1xuICAgIHJldHVybjtcbiAgfVxuXG4gIGNvbnN0IHJlbmRlcmVyID0gbmV3IFRyZWVSZW5kZXJlcihzdmdFbGVtZW50KTtcbiAgcmVuZGVyZXIubG9hZEdyYXBoKGdyYXBoVXJsKTtcbiAgY29udGFpbmVyLnNldEF0dHJpYnV0ZSgnZGF0YS1pdHJlZS1pbml0aWFsaXplZCcsICcxJyk7XG5cbiAgaWYgKGNlbnRlckJ0bikge1xuICAgIGNlbnRlckJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHJlbmRlcmVyLmNlbnRlck9uUm9vdCgpO1xuICAgIH0pO1xuICB9XG59XG5cbmZ1bmN0aW9uIGluaXRBbGxDb250YWluZXJzKHJvb3QgPSBkb2N1bWVudCkge1xuICByb290LnF1ZXJ5U2VsZWN0b3JBbGwoJ1tkYXRhLWltcHJvdmVkLXRyZWVdOm5vdChbZGF0YS1pdHJlZS1pbml0aWFsaXplZF0pJykuZm9yRWFjaChpbml0Q29udGFpbmVyKTtcbn1cblxuZnVuY3Rpb24gb2JzZXJ2ZUFqYXhUYWJzKCkge1xuICBjb25zdCB0YWJSb290ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2luZGl2aWR1YWwtdGFicycpO1xuXG4gIGlmICghdGFiUm9vdCB8fCB0YWJSb290Lmhhc0F0dHJpYnV0ZSgnZGF0YS1pdHJlZS1vYnNlcnZlcicpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgdGFiUm9vdC5zZXRBdHRyaWJ1dGUoJ2RhdGEtaXRyZWUtb2JzZXJ2ZXInLCAnMScpO1xuXG4gIGNvbnN0IG9ic2VydmVyID0gbmV3IE11dGF0aW9uT2JzZXJ2ZXIoKCkgPT4ge1xuICAgIGluaXRBbGxDb250YWluZXJzKHRhYlJvb3QpO1xuICB9KTtcblxuICBvYnNlcnZlci5vYnNlcnZlKHRhYlJvb3QsIHsgY2hpbGRMaXN0OiB0cnVlLCBzdWJ0cmVlOiB0cnVlIH0pO1xuICBpbml0QWxsQ29udGFpbmVycyh0YWJSb290KTtcbn1cblxuZnVuY3Rpb24gb25SZWFkeShjYWxsYmFjaykge1xuICBpZiAoZG9jdW1lbnQucmVhZHlTdGF0ZSAhPT0gJ2xvYWRpbmcnKSB7XG4gICAgY2FsbGJhY2soKTtcbiAgfSBlbHNlIHtcbiAgICBkb2N1bWVudC5hZGRFdmVudExpc3RlbmVyKCdET01Db250ZW50TG9hZGVkJywgY2FsbGJhY2spO1xuICB9XG59XG5cbi8vIEV4cG9ydCBmb3IgZ2xvYmFsIGFjY2Vzc1xud2luZG93LkltcHJvdmVkVHJlZSA9IHtcbiAgVHJlZVJlbmRlcmVyLFxuXG4gIC8qKlxuICAgKiBJbml0aWFsaXplIHRyZWUgdmlzdWFsaXphdGlvblxuICAgKi9cbiAgaW5pdChncmFwaFVybCwgc3ZnRWxlbWVudCwgb3B0aW9ucyA9IHt9KSB7XG4gICAgY29uc3QgcmVuZGVyZXIgPSBuZXcgVHJlZVJlbmRlcmVyKHN2Z0VsZW1lbnQsIG9wdGlvbnMpO1xuICAgIHJlbmRlcmVyLmxvYWRHcmFwaChncmFwaFVybCk7XG4gICAgcmV0dXJuIHJlbmRlcmVyO1xuICB9LFxuXG4gIGluaXRBbGxDb250YWluZXJzLFxufTtcblxub25SZWFkeSgoKSA9PiB7XG4gIGluaXRBbGxDb250YWluZXJzKCk7XG4gIG9ic2VydmVBamF4VGFicygpO1xufSk7XG4iXSwibmFtZXMiOlsiVHJlZVJlbmRlcmVyIiwic3ZnRWxlbWVudCIsIl9zdmdFbGVtZW50JHBhcmVudEVsZSIsIl9zdmdFbGVtZW50JHBhcmVudEVsZTIiLCJvcHRpb25zIiwiYXJndW1lbnRzIiwibGVuZ3RoIiwidW5kZWZpbmVkIiwiX2NsYXNzQ2FsbENoZWNrIiwic3ZnIiwiY29uZmlnIiwiX29iamVjdFNwcmVhZCIsIm5vZGVTaXplIiwiZ2VuU3BhY2luZyIsInNpYmxpbmdTcGFjaW5nIiwic2NhbGUiLCJwYW5YIiwicGFuWSIsImN1cnJlbnRHcmFwaCIsImxvYWRpbmciLCJwYXJlbnRFbGVtZW50IiwicXVlcnlTZWxlY3RvciIsInRydW5jYXRlZE5vdGljZSIsInNldHVwRXZlbnRIYW5kbGVycyIsIl9jcmVhdGVDbGFzcyIsImtleSIsInZhbHVlIiwibG9hZEdyYXBoIiwiZ3JhcGhVcmwiLCJfdGhpcyIsInBhcmFtcyIsInVybCIsIlVSTCIsIndpbmRvdyIsImxvY2F0aW9uIiwib3JpZ2luIiwiT2JqZWN0Iiwia2V5cyIsImZvckVhY2giLCJzZWFyY2hQYXJhbXMiLCJzZXQiLCJzaG93TG9hZGluZyIsImZldGNoIiwidG9TdHJpbmciLCJ0aGVuIiwicmVzcG9uc2UiLCJvayIsIkVycm9yIiwiY29uY2F0Iiwic3RhdHVzIiwianNvbiIsImdyYXBoIiwicmVuZGVyR3JhcGgiLCJlcnJvciIsImNvbnNvbGUiLCJzaG93RXJyb3IiLCJub2RlcyIsImlubmVySFRNTCIsIm5vZGVzQnlHZW4iLCJub2RlIiwiZ2VuZXJhdGlvbiIsInB1c2giLCJub2RlUG9zaXRpb25zIiwiY2FsY3VsYXRlUG9zaXRpb25zIiwiZHJhd0VkZ2VzIiwiZWRnZXMiLCJkcmF3Tm9kZXMiLCJzZXRWaWV3Qm94Iiwic2hvd1RydW5jYXRlZE5vdGljZSIsIkJvb2xlYW4iLCJtZXRhIiwidHJ1bmNhdGVkIiwicG9zaXRpb25zIiwiZ2VuIiwicGFyc2VJbnQiLCJ5IiwidG90YWxXaWR0aCIsInhTdGFydCIsImluZGV4IiwiaWQiLCJ4IiwiX3RoaXMyIiwiZWRnZSIsImZyb21Qb3MiLCJmcm9tIiwidG9Qb3MiLCJ0byIsImxpbmUiLCJkb2N1bWVudCIsImNyZWF0ZUVsZW1lbnROUyIsInNldEF0dHJpYnV0ZSIsIlN0cmluZyIsImFwcGVuZENoaWxkIiwiX3RoaXMzIiwicG9zIiwiZyIsInJlY3QiLCJzZXgiLCJ0ZXh0IiwidGV4dENvbnRlbnQiLCJsYWJlbCIsInN1YnN0cmluZyIsImFkZEV2ZW50TGlzdGVuZXIiLCJocmVmIiwidmFsdWVzIiwibWluWCIsIk1hdGgiLCJtaW4iLCJhcHBseSIsIl90b0NvbnN1bWFibGVBcnJheSIsIm1hcCIsInAiLCJtaW5ZIiwibWF4WCIsIm1heCIsIm1heFkiLCJfdGhpczQiLCJlIiwicHJldmVudERlZmF1bHQiLCJkZWx0YSIsImRlbHRhWSIsInVwZGF0ZVRyYW5zZm9ybSIsImRyYWdnaW5nIiwic3RhcnRYIiwic3RhcnRZIiwib3JpZ2luUGFuWCIsIm9yaWdpblBhblkiLCJjbGllbnRYIiwiY2xpZW50WSIsInNldFBvaW50ZXJDYXB0dXJlIiwicG9pbnRlcklkIiwiY2xhc3NMaXN0IiwiYWRkIiwic3RvcERyYWciLCJyZW1vdmUiLCJzdHlsZSIsInRyYW5zZm9ybSIsImNlbnRlck9uUm9vdCIsInNob3ciLCJkaXNwbGF5IiwibWVzc2FnZSIsImRlZmF1bHQiLCJpbml0Q29udGFpbmVyIiwiY29udGFpbmVyIiwiaGFzQXR0cmlidXRlIiwiZGF0YXNldCIsImNlbnRlckJ0biIsInJlbmRlcmVyIiwiaW5pdEFsbENvbnRhaW5lcnMiLCJyb290IiwicXVlcnlTZWxlY3RvckFsbCIsIm9ic2VydmVBamF4VGFicyIsInRhYlJvb3QiLCJnZXRFbGVtZW50QnlJZCIsIm9ic2VydmVyIiwiTXV0YXRpb25PYnNlcnZlciIsIm9ic2VydmUiLCJjaGlsZExpc3QiLCJzdWJ0cmVlIiwib25SZWFkeSIsImNhbGxiYWNrIiwicmVhZHlTdGF0ZSIsIkltcHJvdmVkVHJlZSIsImluaXQiXSwic291cmNlUm9vdCI6IiJ9