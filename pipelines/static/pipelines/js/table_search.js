(function () {
  var DEFAULT_PAGE_SIZE = 10;

  function normalize(text) {
    return (text || '').toString().toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function getDataRows(table) {
    return Array.from(table.querySelectorAll('tr')).filter(function (row) {
      return !row.querySelector('th') && !row.classList.contains('no-results-row');
    });
  }

  function getColCount(table) {
    var headerCells = table.querySelectorAll('tr:first-child th');
    if (headerCells.length) return headerCells.length;
    var firstRowCells = table.querySelectorAll('tr:first-child td');
    return firstRowCells.length || 1;
  }

  function rowFullText(row) {
    return normalize(row.getAttribute('data-search-text') || row.innerText || row.textContent || '');
  }

  function firstCellText(row) {
    var first = row.querySelector('td');
    return normalize(first ? (first.innerText || first.textContent || '') : '');
  }

  function ensurePaginator(table) {
    var wrap = table.closest('.table-wrap') || table.parentElement;
    if (!wrap) return null;

    var existing = wrap.querySelector('.table-pagination[data-for="' + table.id + '"]');
    if (existing) return existing;

    var pager = document.createElement('div');
    pager.className = 'table-pagination';
    pager.setAttribute('data-for', table.id);
    pager.innerHTML =
      '<button type="button" class="page-btn page-prev">Previous</button>' +
      '<span class="page-info"></span>' +
      '<button type="button" class="page-btn page-next">Next</button>';
    wrap.appendChild(pager);
    return pager;
  }

  function removeNoResults(table) {
    table.querySelectorAll('.no-results-row').forEach(function (row) { row.remove(); });
  }

  function addNoResults(table, message) {
    removeNoResults(table);
    var row = document.createElement('tr');
    row.className = 'no-results-row';
    var cell = document.createElement('td');
    cell.colSpan = getColCount(table);
    cell.textContent = message;
    row.appendChild(cell);
    table.appendChild(row);
  }

  function findMatchedRows(rows, query) {
    if (!query) return rows;

    /* Smart live search:
       1) If the first column has an exact match, show only exact rows.
          Example: searching M1 shows pipeline M1, not M1/L1, M1/L1/A, etc.
       2) Otherwise, use normal live contains search across the row.
    */
    var exactFirstColumn = rows.filter(function (row) {
      return firstCellText(row) === query;
    });
    if (exactFirstColumn.length) return exactFirstColumn;

    return rows.filter(function (row) {
      return rowFullText(row).indexOf(query) !== -1;
    });
  }

  function updateTable(table) {
    if (!table) return;

    var rawQuery = table.dataset.searchRaw || table.dataset.searchQuery || '';
    var query = normalize(rawQuery);
    var rows = getDataRows(table);
    var pageSize = parseInt(table.dataset.pageSize || DEFAULT_PAGE_SIZE, 10);
    var currentPage = parseInt(table.dataset.currentPage || '1', 10);
    if (!pageSize || pageSize < 1) pageSize = DEFAULT_PAGE_SIZE;

    removeNoResults(table);

    var matchedRows = findMatchedRows(rows, query);

    var totalPages = Math.max(1, Math.ceil(matchedRows.length / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;
    table.dataset.currentPage = String(currentPage);

    rows.forEach(function (row) {
      row.style.display = 'none';
    });

    if (matchedRows.length === 0) {
      addNoResults(table, query ? 'No records found for: ' + rawQuery : 'No records found.');
    } else {
      var start = (currentPage - 1) * pageSize;
      matchedRows.slice(start, start + pageSize).forEach(function (row) {
        row.style.display = '';
      });
    }

    var pager = ensurePaginator(table);
    if (pager) {
      var prev = pager.querySelector('.page-prev');
      var next = pager.querySelector('.page-next');
      var info = pager.querySelector('.page-info');
      var startItem = matchedRows.length ? ((currentPage - 1) * pageSize + 1) : 0;
      var endItem = Math.min(currentPage * pageSize, matchedRows.length);

      info.textContent = 'Rows ' + startItem + '-' + endItem + ' of ' + matchedRows.length + ' | Page ' + currentPage + ' of ' + totalPages;
      prev.disabled = currentPage <= 1;
      next.disabled = currentPage >= totalPages;
      pager.style.display = rows.length > pageSize || query ? 'flex' : 'none';

      prev.onclick = function () {
        table.dataset.currentPage = String(Math.max(1, currentPage - 1));
        updateTable(table);
      };
      next.onclick = function () {
        table.dataset.currentPage = String(Math.min(totalPages, currentPage + 1));
        updateTable(table);
      };
    }
  }

  function pageParamIsLast() {
    try {
      return new URLSearchParams(window.location.search).get('page') === 'last';
    } catch (error) {
      return false;
    }
  }

  function connectSearchForm(form) {
    var tableId = form.getAttribute('data-table-search');
    var table = document.getElementById(tableId);
    var input = form.querySelector('input[type="search"]');
    var clearBtn = form.querySelector('[data-clear-search]');
    if (!table || !input) return;

    table.dataset.searchQuery = normalize(input.value || '');
    table.dataset.searchRaw = input.value || '';
    table.dataset.currentPage = pageParamIsLast() ? '999999' : '1';

    function runSearch(pageOverride) {
      table.dataset.searchQuery = normalize(input.value || '');
      table.dataset.searchRaw = input.value || '';
      table.dataset.currentPage = pageOverride === 'last' ? '999999' : '1';
      updateTable(table);
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      runSearch(pageParamIsLast() ? 'last' : null);
    });

    input.addEventListener('input', runSearch);
    input.addEventListener('keyup', runSearch);
    input.addEventListener('search', runSearch);

    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        input.value = '';
        runSearch(pageParamIsLast() ? 'last' : null);
        input.focus();
      });
    }

    runSearch(pageParamIsLast() ? 'last' : null);
  }

  function initAllPaginatedTables() {
    document.querySelectorAll('.table-wrap table').forEach(function (table, index) {
      if (!table.id) table.id = 'autoPaginatedTable' + index;
      table.dataset.currentPage = table.dataset.currentPage || (pageParamIsLast() ? '999999' : '1');
      table.dataset.searchQuery = table.dataset.searchQuery || '';
      table.dataset.searchRaw = table.dataset.searchRaw || '';
      updateTable(table);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('form[data-table-search]').forEach(connectSearchForm);
    initAllPaginatedTables();
  });
})();
