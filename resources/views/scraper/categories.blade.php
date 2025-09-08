{{-- resources/views/scraper/productos.blade.php --}}
<x-app-layout>
    <x-slot name="header">
        <h2 class="font-semibold text-xl text-gray-800 leading-tight">
            Scraping de Productos
        </h2>
    </x-slot>

    <div class="py-8">
        <div class="max-w-5xl mx-auto sm:px-6 lg:px-8">
            <div class="bg-white shadow-sm sm:rounded-xl ring-1 ring-gray-200 p-6">
                <form id="runForm" class="grid grid-cols-1 md:grid-cols-4 gap-4" onsubmit="startStream(event)">
                    <div>
                        <label for="from_id" class="block text-sm font-medium text-gray-700">Desde ID (exclusivo)</label>
                        <input id="from_id" name="from_id" type="number" min="0" value="120"
                               class="mt-1 block w-full rounded-lg border-gray-300 focus:border-indigo-500 focus:ring-indigo-500" required />
                    </div>
                    <div>
                        <label for="limit" class="block text-sm font-medium text-gray-700">Límite</label>
                        <input id="limit" name="limit" type="number" min="1" max="10000" value="200"
                               class="mt-1 block w-full rounded-lg border-gray-300 focus:border-indigo-500 focus:ring-indigo-500" required />
                    </div>
                    <div>
                        <label for="max_pages" class="block text-sm font-medium text-gray-700">Máx. páginas/categoría</label>
                        <input id="max_pages" name="max_pages" type="number" min="1" max="20" value="7"
                               class="mt-1 block w-full rounded-lg border-gray-300 focus:border-indigo-500 focus:ring-indigo-500" />
                    </div>
                    <div>
                        <label for="concurrent" class="block text-sm font-medium text-gray-700">Concurrencia</label>
                        <input id="concurrent" name="concurrent" type="number" min="1" max="200" value="55"
                               class="mt-1 block w-full rounded-lg border-gray-300 focus:border-indigo-500 focus:ring-indigo-500" />
                    </div>

                    <div class="md:col-span-4 flex items-center gap-3 mt-2">
                        <button id="runBtn" type="submit"
                                class="inline-flex items-center px-4 py-2 bg-indigo-600">
                            Ejecutar
                        </button>
                        <button type="button" onclick="stopStream()"
                                class="px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200">
                            Detener
                        </button>
                    </div>
                </form>

                {{-- Stats --}}
                <div class="mt-6 grid grid-cols-4 gap-4">
                    <div class="p-3 rounded-lg bg-gray-50 text-center">
                        <div class="text-xs text-gray-500">Total</div>
                        <div class="text-lg font-semibold" id="total">0</div>
                    </div>
                    <div class="p-3 rounded-lg bg-blue-50 text-center">
                        <div class="text-xs text-blue-700">Procesadas</div>
                        <div class="text-lg font-semibold text-blue-700" id="processed">0</div>
                    </div>
                    <div class="p-3 rounded-lg bg-green-50 text-center">
                        <div class="text-xs text-green-700">Éxitos</div>
                        <div class="text-lg font-semibold text-green-700" id="success">0</div>
                    </div>
                    <div class="p-3 rounded-lg bg-red-50 text-center">
                        <div class="text-xs text-red-700">Errores</div>
                        <div class="text-lg font-semibold text-red-700" id="error">0</div>
                    </div>
                </div>

                {{-- Barra de progreso --}}
                <div class="mt-6">
                    <div class="flex justify-between text-sm text-gray-600 mb-1">
                        <span>Progreso</span>
                        <span id="progressText">0%</span>
                    </div>
                    <div class="w-full bg-gray-200 rounded-full h-3">
                        <div id="progressBar" class="bg-indigo-600 h-3 rounded-full transition-all" style="width: 0%;"></div>
                    </div>
                </div>

                {{-- Logs --}}
                <div class="mt-6">
                    <label class="block text-sm font-medium text-gray-700 mb-1">Logs</label>
                    <pre id="logBox" class="bg-black text-green-200 p-3 rounded-lg h-80 overflow-auto text-xs"></pre>
                </div>
            </div>
        </div>
    </div>

    <script>
        let es = null;

        const MAX_LOG_LINES = 100;

        function appendLog(line) {
            const box = document.getElementById('logBox');
            box.textContent += line + "\n";
            const lines = box.textContent.split('\n');
            if (lines.length > MAX_LOG_LINES) {
                box.textContent = lines.slice(lines.length - MAX_LOG_LINES).join('\n');
            }
            box.scrollTop = box.scrollHeight;
        }

        function updateUI(data) {
            document.getElementById('total').textContent     = data.total ?? 0;
            document.getElementById('processed').textContent = data.processed ?? 0;
            document.getElementById('success').textContent   = data.success ?? 0;
            document.getElementById('error').textContent     = data.error ?? 0;

            const pct = data.percent ?? 0;
            document.getElementById('progressBar').style.width = pct + '%';
            document.getElementById('progressText').textContent = pct + '%';
        }

        function startStream(e) {
            e.preventDefault();
            stopStream();
            document.getElementById('logBox').textContent = '';
            updateUI({ total:0, processed:0, success:0, error:0, percent:0 });

            const from_id   = document.getElementById('from_id').value;
            const limit     = document.getElementById('limit').value;
            const max_pages = document.getElementById('max_pages').value;
            const concurrent= document.getElementById('concurrent').value;

            const params = new URLSearchParams({ from_id, limit });
            if (max_pages)  params.append('max_pages', max_pages);
            if (concurrent) params.append('concurrent', concurrent);

            const url = `{{ route('scraper.categories.stream') }}?` + params.toString();
            es = new EventSource(url);

            es.onmessage = (ev) => {
                try {
                    const data = JSON.parse(ev.data);
                    updateUI(data);
                    if (data.log) appendLog(data.log);
                } catch (_) {}
            };

            es.addEventListener('done', () => {
                appendLog('--- FIN ---');
                stopStream();
            });

            es.addEventListener('error', () => {
                appendLog('[SSE] error en la conexión');
            });

            document.getElementById('runBtn').disabled = true;
        }

        function stopStream() {
            if (es) { es.close(); es = null; }
            document.getElementById('runBtn').disabled = false;
        }
    </script>
</x-app-layout>
