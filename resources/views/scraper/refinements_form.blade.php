{{-- resources/views/scraper/refinements_form.blade.php --}}
<x-app-layout>
    <x-slot name="header">
        <h2 class="font-semibold text-xl text-gray-800 leading-tight">
            Scraper de Refinamientos (Amazon)
        </h2>
    </x-slot>

    <div class="py-8">
        <div class="max-w-4xl mx-auto sm:px-6 lg:px-8">
            <div class="bg-white shadow-sm sm:rounded-xl ring-1 ring-gray-200 p-6">
                <form id="scraper-form" class="space-y-6" onsubmit="startStream(event)">
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div>
                            <label for="from_id" class="block text-sm font-medium text-gray-700">
                                Desde ID de categoría (exclusivo)
                            </label>
                            <input type="number" id="from_id" name="from_id" min="0" value="120" required
                                   class="mt-1 block w-full rounded-lg border-gray-300 focus:border-indigo-500 focus:ring-indigo-500"/>
                            <p class="mt-1 text-xs text-gray-500">Ej: si pones 120, toma IDs &gt; 120.</p>
                        </div>

                        <div>
                            <label for="limit" class="block text-sm font-medium text-gray-700">Límite</label>
                            <input type="number" id="limit" name="limit" min="1" max="200" value="5" required
                                   class="mt-1 block w-full rounded-lg border-gray-300 focus:border-indigo-500 focus:ring-indigo-500"/>
                            <p class="mt-1 text-xs text-gray-500">Máximo recomendado: 200.</p>
                        </div>
                    </div>

                    <div class="flex items-center gap-3">
                        <button id="runBtn" type="submit"
                                class="inline-flex items-center px-4 py-2 bg-indigo-600">
                            Ejecutar
                        </button>
                        <button type="button" onclick="stopStream()"
                                class="px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200">
                            Detener
                        </button>
                    </div>

                    {{-- Stats --}}
                    <div class="mt-6 grid grid-cols-3 gap-4">
                        <div class="p-3 rounded-lg bg-gray-50 text-center">
                            <div class="text-xs text-gray-500">Total</div>
                            <div class="text-lg font-semibold" id="total">0</div>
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
                        <pre id="logBox" class="bg-black text-green-200 p-3 rounded-lg h-72 overflow-auto text-xs"></pre>
                    </div>
                </form>
            </div>
        </div>
    </div>

    <script>
        let evtSource = null;
        let processed = 0; // categorías avanzadas para la barra
        let total = 0;     // límite elegido

        function appendLog(line) {
            const box = document.getElementById('logBox');
            box.textContent += line + "\n";
            box.scrollTop = box.scrollHeight;
        }

        function updateProgress() {
            const pct = total ? Math.min(100, Math.round((processed / total) * 100)) : 0;
            document.getElementById('progressBar').style.width = pct + '%';
            document.getElementById('progressText').textContent = pct + '%';
        }

        function startStream(e) {
            e.preventDefault();
            stopStream(); // por si había uno abierto

            processed = 0;
            total = parseInt(document.getElementById('limit').value || '0', 10);
            updateProgress();

            // reset UI
            document.getElementById('logBox').textContent = '';
            document.getElementById('total').textContent = '0';
            document.getElementById('success').textContent = '0';
            document.getElementById('error').textContent = '0';
            document.getElementById('runBtn').disabled = true;

            const fromId = document.getElementById('from_id').value;
            const limit  = document.getElementById('limit').value;

            const url = `{{ route('scraper.stream') }}?from_id=${encodeURIComponent(fromId)}&limit=${encodeURIComponent(limit)}`;
            evtSource = new EventSource(url);

            // Log "normal" (event: message)
            evtSource.onmessage = (event) => {
                const line = event.data || '';
                if (line.startsWith('Scrapeando:')) {
                    processed++;
                    updateProgress();
                }
                appendLog(line);
            };

            // Contadores (event: status)
            evtSource.addEventListener('status', (e) => {
                // data: STATUS total=..., success=..., error=...
                const parts = (e.data || '').replace(/^STATUS\s+/, '').trim().split(/\s+/);
                const stats = {};
                for (const p of parts) {
                    const [k, v] = p.split('=');
                    if (k) stats[k] = v;
                }
                if (stats.total !== undefined)   document.getElementById('total').textContent = stats.total;
                if (stats.success !== undefined) document.getElementById('success').textContent = stats.success;
                if (stats.error !== undefined)   document.getElementById('error').textContent = stats.error;
            });

            // Errores del stream
            evtSource.addEventListener('error', (event) => {
                appendLog('[error] ' + (event.data || 'SSE error'));
            });

            // Fin del proceso
            evtSource.addEventListener('done', () => {
                appendLog('--- FIN ---');
                stopStream();
            });

            // keep-alive (no hacemos nada, solo mantiene el canal)
            evtSource.addEventListener('ping', () => {});
        }

        function stopStream() {
            if (evtSource) {
                evtSource.close();
                evtSource = null;
            }
            document.getElementById('runBtn').disabled = false;
        }
    </script>
</x-app-layout>
