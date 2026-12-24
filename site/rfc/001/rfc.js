(function () {
  "use strict";

  var SCHEMA_URL = "../../data/rfc-001-wire-schema.json";

  var GROUP_META = {
    ccsds: { label: "CCSDS Header", cls: "grp-ccsds" },
    control: { label: "Control / Flags", cls: "grp-control" },
    identifiers: { label: "Identifiers", cls: "grp-id" },
    ephemeris: { label: "Ephemeris / Cov", cls: "grp-ephem" },
    maneuver: { label: "Maneuver Bid", cls: "grp-bid" },
    crypto: { label: "Crypto / CRC", cls: "grp-crypto" }
  };

  var FIELD_SPANS = [
    2, 2, 2, 2, 2, 3, 3,
    8, 8,
    6, 6, 4,
    4, 4, 4, 4,
    3, 3, 4, 3, 3,
    6, 6, 4,
    12, 4
  ];

  var BITFIELD_TABLES = {
    ccsds_word0: [
      { bits: "15..13", name: "version", value: "0b000 (CCSDS v1)" },
      { bits: "12", name: "pkt_type", value: "1 = TC (0x401), 0 = TM (0x402)" },
      { bits: "11", name: "sec_hdr_flag", value: "1 (secondary header present)" },
      { bits: "10..0", name: "apid", value: "0x401 ROW_PROPOSAL_TC | 0x402 ROW_COMMIT_TM" }
    ],
    ccsds_word1: [
      { bits: "15..14", name: "seq_flags", value: "0b11 (standalone unsegmented packet)" },
      { bits: "13..0", name: "seq_count", value: "modulo 16384 packet sequence counter" }
    ],
    row_version_phase: [
      { bits: "7..4", name: "row_version", value: "1 (SOVRELT-ROW-RFC-001 v1)" },
      { bits: "3..0", name: "row_phase", value: "0=PROPOSAL, 1=COUNTER_BID, 2=COMMIT, 3=ABORT_SAFE_HOLD" }
    ],
    fdir_and_flags: [
      { bits: "7..5", name: "reserved", value: "0b000 (MUST be zero)" },
      { bits: "4", name: "hard_koz_active", value: "1 when hard KOZ floor enforced" },
      { bits: "3", name: "privacy_masked", value: "1 when zero EO target coordinates transmitted" },
      { bits: "2", name: "ground_blackout", value: "1 during GS-SG contact loss" },
      { bits: "1..0", name: "fdir_mode", value: "0=NOMINAL, 1=LOCAL_ISOLATED, 2=GLOBAL_BIAS_DECOUPLED, 3=CONSENSUS_FREEZE" }
    ]
  };

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function hexByte(n) {
    return "0x" + Number(n).toString(16).toUpperCase().padStart(2, "0");
  }

  function visualGroup(field) {
    if (field.group === "ccsds_header") return GROUP_META.ccsds;
    if (field.group === "row_header") {
      if (field.name === "operator_sat_tag" || field.name === "peer_sat_tag") {
        return GROUP_META.identifiers;
      }
      return GROUP_META.control;
    }
    if (field.group === "kinematics" || field.group === "conjunction") return GROUP_META.ephemeris;
    if (field.group === "negotiation") return GROUP_META.maneuver;
    return GROUP_META.crypto;
  }

  function analyzeLayout(schema) {
    var totalSize = Number(schema.packet_size_bytes) || 256;
    var fields = Array.isArray(schema.fields) ? schema.fields.slice() : [];
    var hits = new Uint16Array(totalSize);
    var overlaps = 0;
    var gaps = 0;
    var covered = 0;

    fields.forEach(function (field) {
      var start = Number(field.offset);
      var end = Number(field.end_offset);
      for (var b = start; b <= end && b < totalSize; b += 1) {
        if (b >= 0) hits[b] += 1;
      }
    });

    for (var i = 0; i < totalSize; i += 1) {
      if (hits[i] === 0) gaps += 1;
      else {
        covered += 1;
        if (hits[i] > 1) overlaps += 1;
      }
    }

    return {
      fieldCount: fields.length,
      packetBytes: totalSize,
      coveredBytes: covered,
      gaps: gaps,
      overlaps: overlaps,
      signedEnd: Number(schema.signed_end_offset) - 1,
      sigOffset: Number(schema.sig_offset),
      sigEnd: Number(schema.sig_offset) + Number(schema.sig_size_bytes) - 1,
      crcOffset: Number(schema.crc_offset),
      crcEnd: Number(schema.crc_offset) + Number(schema.crc_size_bytes) - 1
    };
  }

  function coverageRegionLabel(field, stats) {
    var start = Number(field.offset);
    var end = Number(field.end_offset);
    if (end <= stats.signedEnd) {
      return "Signed + CRC (0.." + stats.signedEnd + ")";
    }
    if (start >= stats.sigOffset && end <= stats.sigEnd) {
      return "Ed25519 Sig + CRC (" + stats.sigOffset + ".." + stats.sigEnd + ")";
    }
    if (start >= stats.crcOffset) {
      return "CRC-16-CCITT Trailer (" + stats.crcOffset + ".." + stats.crcEnd + ")";
    }
    return "Mixed boundary";
  }

  function renderSummary(summaryEl, rulerLabelEl, stats) {
    if (summaryEl) {
      var contiguityOk = stats.gaps === 0 && stats.overlaps === 0 && stats.coveredBytes === stats.packetBytes;
      summaryEl.innerHTML =
        '<div class="wire-summary-cell">' +
          '<span class="wire-summary-lbl">Fields</span>' +
          '<span class="wire-summary-val val-cyan">' + escapeHtml(stats.fieldCount) + " fields</span>" +
        "</div>" +
        '<div class="wire-summary-cell">' +
          '<span class="wire-summary-lbl">Frame Size</span>' +
          '<span class="wire-summary-val">' + escapeHtml(stats.packetBytes) + " bytes</span>" +
        "</div>" +
        '<div class="wire-summary-cell">' +
          '<span class="wire-summary-lbl">Contiguity Check</span>' +
          '<span class="wire-summary-val ' + (contiguityOk ? "val-cyan" : "val-red") + '">' +
            escapeHtml(stats.gaps) + " gaps / " + escapeHtml(stats.overlaps) + " overlaps" +
          "</span>" +
        "</div>" +
        '<div class="wire-summary-cell">' +
          '<span class="wire-summary-lbl">Coverage Regions</span>' +
          '<span class="wire-summary-val">0..' + escapeHtml(stats.signedEnd) + " sig / " +
            escapeHtml(stats.crcOffset) + ".." + escapeHtml(stats.crcEnd) + " crc</span>" +
        "</div>";
    }

    if (rulerLabelEl) {
      var sigLen = stats.sigEnd - stats.sigOffset + 1;
      var crcLen = stats.crcEnd - stats.crcOffset + 1;
      rulerLabelEl.textContent =
        "Signed: 0.." + stats.signedEnd + " (" + (stats.signedEnd + 1) + " B) // " +
        "Sig: " + stats.sigOffset + ".." + stats.sigEnd + " (" + sigLen + " B) // " +
        "CRC: " + stats.crcOffset + ".." + stats.crcEnd + " (" + crcLen + " B)";
    }
  }

  function renderBitfieldHtml(fieldName) {
    var rows = BITFIELD_TABLES[fieldName];
    if (!rows) return "";
    var body = rows.map(function (row) {
      return (
        "<tr>" +
          "<td>" + escapeHtml(row.bits) + "</td>" +
          "<td>" + escapeHtml(row.name) + "</td>" +
          "<td>" + escapeHtml(row.value) + "</td>" +
        "</tr>"
      );
    }).join("");
    return (
      '<div class="wire-table-scroll">' +
        '<table class="wire-bitfield-table" aria-label="Bit layout for ' + escapeHtml(fieldName) + '">' +
          "<thead><tr><th>Bits</th><th>Sub-field</th><th>Encoding</th></tr></thead>" +
          "<tbody>" + body + "</tbody>" +
        "</table>" +
      "</div>"
    );
  }

  function initWireInspector(schema) {
    var summaryEl = document.getElementById("wireSummary");
    var rulerLabelEl = document.getElementById("wireRulerLabel");
    var barEl = document.getElementById("wireBar");
    var gridEl = document.getElementById("wireGrid");
    var inspectorEl = document.getElementById("wireInspector");
    if (!gridEl || !inspectorEl) return;

    var fields = Array.isArray(schema.fields) ? schema.fields : [];
    var stats = analyzeLayout(schema);
    var activeIndex = 0;

    renderSummary(summaryEl, rulerLabelEl, stats);

    if (barEl) {
      barEl.innerHTML = fields.map(function (field, idx) {
        var grp = visualGroup(field);
        var pct = (Number(field.size_bytes) / stats.packetBytes) * 100;
        return (
          '<span class="wire-bar-seg ' + escapeHtml(grp.cls) + '" ' +
            'data-bar-idx="' + escapeHtml(idx) + '" ' +
            'style="width:' + escapeHtml(pct.toFixed(4)) + '%"></span>'
        );
      }).join("");
    }

    gridEl.innerHTML = fields.map(function (field, idx) {
      var grp = visualGroup(field);
      var span = FIELD_SPANS[idx] || 4;
      var wideMobile = idx >= fields.length - 2 ? " is-wide-mobile" : "";
      var start = Number(field.offset);
      var end = Number(field.end_offset);
      var rangeLabel = start === end ? String(start) : start + ".." + end;

      return (
        '<button type="button" ' +
          'class="wire-cell ' + escapeHtml(grp.cls) + " span-" + escapeHtml(span) + wideMobile + '" ' +
          'data-field-idx="' + escapeHtml(idx) + '" ' +
          'aria-pressed="false">' +
          '<span class="wire-cell-top">' +
            "<span>" + escapeHtml(rangeLabel) + "</span>" +
            "<span>" + escapeHtml(field.size_bytes) + " B</span>" +
          "</span>" +
          '<span class="wire-cell-name">' + escapeHtml(field.name) + "</span>" +
          '<span class="wire-cell-type">' + escapeHtml(field.c_type) + "</span>" +
        "</button>"
      );
    }).join("");

    var cellButtons = Array.prototype.slice.call(gridEl.querySelectorAll(".wire-cell"));
    var barSegs = barEl ? Array.prototype.slice.call(barEl.querySelectorAll(".wire-bar-seg")) : [];

    function selectField(idx, focusButton) {
      if (fields.length === 0) return;
      var clamped = Math.max(0, Math.min(fields.length - 1, idx));
      activeIndex = clamped;
      var field = fields[clamped];
      var grp = visualGroup(field);
      var startByte = Number(field.offset);
      var endByte = Number(field.end_offset);
      var bitStart = startByte * 8;
      var bitEnd = (endByte + 1) * 8 - 1;
      var byteRangeDec = startByte === endByte ? String(startByte) : startByte + ".." + endByte;
      var byteRangeHex = startByte === endByte ? hexByte(startByte) : hexByte(startByte) + ".." + hexByte(endByte);
      var sizeBits = Number(field.size_bytes) * 8;

      cellButtons.forEach(function (btn, i) {
        btn.setAttribute("aria-pressed", i === clamped ? "true" : "false");
      });
      barSegs.forEach(function (seg, i) {
        seg.classList.toggle("is-selected", i === clamped);
      });
      if (focusButton && cellButtons[clamped]) {
        cellButtons[clamped].focus();
      }

      var rawFieldName = String(field.name || "");
      var safeFieldName = /^[a-z0-9_]+$/.test(rawFieldName) ? rawFieldName : "";
      var labInspectHref = safeFieldName
        ? "../../lab/?preset=dual_operator_tcas&field=" + encodeURIComponent(safeFieldName)
        : "../../lab/?preset=dual_operator_tcas";

      inspectorEl.innerHTML =
        '<div class="wire-inspector-head">' +
          '<div class="wire-inspector-title-wrap">' +
            '<span class="wire-inspector-kicker">Field ' +
              escapeHtml(String(clamped + 1).padStart(2, "0")) + " / " + escapeHtml(fields.length) +
              " // " + escapeHtml(grp.label) + " (" + escapeHtml(field.group) + ")</span>" +
            '<h3 class="wire-inspector-name">' + escapeHtml(field.name) + "</h3>" +
          "</div>" +
          '<div class="wire-step-controls">' +
            '<button type="button" class="wire-step-btn" id="wirePrevBtn"' + (clamped === 0 ? " disabled" : "") + ">&lt;- Prev</button>" +
            '<button type="button" class="wire-step-btn" id="wireNextBtn"' + (clamped === fields.length - 1 ? " disabled" : "") + ">Next -&gt;</button>" +
          "</div>" +
        "</div>" +
        '<div class="wire-inspector-grid">' +
          '<div class="wire-detail-cell">' +
            '<span class="wire-detail-lbl">Byte Offset</span>' +
            '<span class="wire-detail-val">' + escapeHtml(byteRangeDec) + " (" + escapeHtml(byteRangeHex) + ")</span>" +
          "</div>" +
          '<div class="wire-detail-cell">' +
            '<span class="wire-detail-lbl">Bit Offset</span>' +
            '<span class="wire-detail-val">bit ' + escapeHtml(bitStart) + ".." + escapeHtml(bitEnd) + " (" + escapeHtml(sizeBits) + " b)</span>" +
          "</div>" +
          '<div class="wire-detail-cell">' +
            '<span class="wire-detail-lbl">Size / Endianness</span>' +
            '<span class="wire-detail-val">' + escapeHtml(field.size_bytes) + " B // " + escapeHtml(field.endianness) + "</span>" +
          "</div>" +
          '<div class="wire-detail-cell">' +
            '<span class="wire-detail-lbl">Unit</span>' +
            '<span class="wire-detail-val">' + escapeHtml(field.unit) + "</span>" +
          "</div>" +
          '<div class="wire-detail-cell">' +
            '<span class="wire-detail-lbl">C Struct Type</span>' +
            '<span class="wire-detail-val val-cyan">' + escapeHtml(field.c_type) + "</span>" +
          "</div>" +
          '<div class="wire-detail-cell">' +
            '<span class="wire-detail-lbl">FPP Type</span>' +
            '<span class="wire-detail-val val-amber">' + escapeHtml(field.fpp_type) + "</span>" +
          "</div>" +
          '<div class="wire-detail-cell">' +
            '<span class="wire-detail-lbl">Schema Group</span>' +
            '<span class="wire-detail-val">' + escapeHtml(field.group) + "</span>" +
          "</div>" +
          '<div class="wire-detail-cell">' +
            '<span class="wire-detail-lbl">Integrity Scope</span>' +
            '<span class="wire-detail-val">' + escapeHtml(coverageRegionLabel(field, stats)) + "</span>" +
          "</div>" +
        "</div>" +
        '<div class="wire-inspector-body">' +
          '<p class="wire-inspector-desc">' + escapeHtml(field.description) + "</p>" +
          renderBitfieldHtml(field.name) +
          '<div class="wire-inspector-actions">' +
            '<a class="wire-deep-link" href="' + escapeHtml(labInspectHref) + '">INSPECT LIVE IN /LAB/ -&gt;</a>' +
          "</div>" +
        "</div>";

      var prevBtn = document.getElementById("wirePrevBtn");
      var nextBtn = document.getElementById("wireNextBtn");
      if (prevBtn) {
        prevBtn.addEventListener("click", function () {
          selectField(activeIndex - 1, false);
        });
      }
      if (nextBtn) {
        nextBtn.addEventListener("click", function () {
          selectField(activeIndex + 1, false);
        });
      }
    }

    gridEl.addEventListener("click", function (ev) {
      var btn = ev.target.closest(".wire-cell");
      if (!btn) return;
      var idx = Number(btn.getAttribute("data-field-idx"));
      if (Number.isFinite(idx)) selectField(idx, false);
    });

    gridEl.addEventListener("keydown", function (ev) {
      var btn = ev.target.closest(".wire-cell");
      if (!btn) return;
      var idx = Number(btn.getAttribute("data-field-idx"));
      if (!Number.isFinite(idx)) return;
      if (ev.key === "ArrowRight" || ev.key === "ArrowDown") {
        ev.preventDefault();
        selectField(idx + 1, true);
      } else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") {
        ev.preventDefault();
        selectField(idx - 1, true);
      } else if (ev.key === "Home") {
        ev.preventDefault();
        selectField(0, true);
      } else if (ev.key === "End") {
        ev.preventDefault();
        selectField(fields.length - 1, true);
      }
    });

    selectField(0, false);
  }

  function populateCodePanels(schema) {
    var cEl = document.getElementById("cStructCode");
    var fppEl = document.getElementById("fppStructCode");
    if (cEl && typeof schema.c_struct_snippet === "string") {
      cEl.textContent = schema.c_struct_snippet;
    }
    if (fppEl && typeof schema.fpp_struct_snippet === "string") {
      fppEl.textContent = schema.fpp_struct_snippet;
    }
  }

  function fallbackCopy(text) {
    return new Promise(function (resolve, reject) {
      try {
        var area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        var ok = document.execCommand("copy");
        document.body.removeChild(area);
        if (ok) resolve();
        else reject(new Error("execCommand copy failed"));
      } catch (err) {
        reject(err);
      }
    });
  }

  var COPY_ICON_SVG =
    '<svg class="copy-btn-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.2" />' +
      '<path d="M10.5 5.5V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v5.5a1 1 0 0 0 1 1h1.5" />' +
    "</svg>";

  var CHECK_ICON_SVG =
    '<svg class="copy-btn-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M3 8.5l3.2 3.2L13 5" />' +
    "</svg>";

  function setCopyIcon(btn, svgMarkup, pop) {
    var existing = btn.querySelector(".copy-btn-icon");
    if (!existing) return;
    existing.outerHTML = svgMarkup;
    if (pop) {
      var next = btn.querySelector(".copy-btn-icon");
      if (next) {
        next.classList.remove("is-icon-pop");
        void next.getBoundingClientRect();
        next.classList.add("is-icon-pop");
      }
    }
  }

  function initCopyButtons() {
    var buttons = document.querySelectorAll("[data-copy-target]");
    buttons.forEach(function (btn) {
      var labelEl = btn.querySelector(".copy-btn-label");
      var originalLabel = labelEl ? labelEl.textContent : btn.textContent;
      var timerId = null;

      btn.addEventListener("click", function () {
        var targetId = btn.getAttribute("data-copy-target");
        var codeEl = targetId ? document.getElementById(targetId) : null;
        if (!codeEl) return;
        var text = codeEl.textContent || "";

        var writePromise = (navigator.clipboard && typeof navigator.clipboard.writeText === "function")
          ? navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); })
          : fallbackCopy(text);

        writePromise.then(function () {
          btn.classList.add("is-copied");
          btn.setAttribute("aria-label", "Copied " + originalLabel);
          setCopyIcon(btn, CHECK_ICON_SVG, true);
          if (timerId) window.clearTimeout(timerId);
          timerId = window.setTimeout(function () {
            btn.classList.remove("is-copied");
            btn.removeAttribute("aria-label");
            if (labelEl) labelEl.textContent = originalLabel;
            setCopyIcon(btn, COPY_ICON_SVG, false);
          }, 1800);
        }).catch(function () {
          if (labelEl) labelEl.textContent = "COPY FAILED";
          else btn.textContent = "COPY FAILED";
          if (timerId) window.clearTimeout(timerId);
          timerId = window.setTimeout(function () {
            if (labelEl) labelEl.textContent = originalLabel;
            else btn.textContent = originalLabel;
            setCopyIcon(btn, COPY_ICON_SVG, false);
          }, 1800);
        });
      });
    });
  }

  function initToc() {
    var toggle = document.getElementById("tocToggle");
    var body = document.getElementById("tocBody");
    var hint = document.getElementById("tocToggleHint");
    var links = Array.prototype.slice.call(document.querySelectorAll("#rfcTocNav .rfc-toc-link"));

    if (toggle && body) {
      toggle.addEventListener("click", function () {
        var open = toggle.getAttribute("aria-expanded") !== "true";
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        body.classList.toggle("is-open", open);
        if (hint) hint.textContent = open ? "COLLAPSE" : "EXPAND";
      });

      links.forEach(function (link) {
        link.addEventListener("click", function () {
          if (window.matchMedia("(max-width: 1024px)").matches) {
            toggle.setAttribute("aria-expanded", "false");
            body.classList.remove("is-open");
            if (hint) hint.textContent = "EXPAND";
          }
        });
      });
    }

    if (!("IntersectionObserver" in window) || links.length === 0) return;

    var sections = links
      .map(function (link) {
        var href = link.getAttribute("href") || "";
        return href.startsWith("#") ? document.querySelector(href) : null;
      })
      .filter(Boolean);

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var id = entry.target.getAttribute("id");
          links.forEach(function (link) {
            link.classList.toggle("is-active", link.getAttribute("href") === "#" + id);
          });
        });
      },
      { rootMargin: "-20% 0px -65% 0px", threshold: 0 }
    );

    sections.forEach(function (sec) {
      observer.observe(sec);
    });
  }

  function showLoadError(message) {
    var gridEl = document.getElementById("wireGrid");
    var inspectorEl = document.getElementById("wireInspector");
    var msg = escapeHtml(message);
    if (gridEl) {
      gridEl.innerHTML = '<div class="wire-error" style="grid-column: 1 / -1;">Failed to load rfc-001-wire-schema.json: ' + msg + "</div>";
    }
    if (inspectorEl) {
      inspectorEl.innerHTML =
        '<div class="wire-inspector-head"><div class="wire-inspector-title-wrap">' +
        '<span class="wire-inspector-kicker">Schema Error</span>' +
        '<h3 class="wire-inspector-name">Serve over HTTP to hydrate wire inspector</h3>' +
        "</div></div>";
    }
    var cEl = document.getElementById("cStructCode");
    var fppEl = document.getElementById("fppStructCode");
    if (cEl) cEl.textContent = "Unable to load c_struct_snippet: " + message;
    if (fppEl) fppEl.textContent = "Unable to load fpp_struct_snippet: " + message;
  }

  initToc();
  initCopyButtons();

  fetch(SCHEMA_URL, { cache: "no-store" })
    .then(function (resp) {
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      return resp.json();
    })
    .then(function (schema) {
      initWireInspector(schema);
      populateCodePanels(schema);
    })
    .catch(function (err) {
      showLoadError(err && err.message ? err.message : String(err));
    });
})();
