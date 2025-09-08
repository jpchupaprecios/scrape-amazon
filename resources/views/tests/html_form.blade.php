{{-- resources/views/tests/html_form.blade.php --}}
<x-app-layout>
    <x-slot name="header">
        <h2 class="font-semibold text-xl text-gray-800 leading-tight">
            Scraper simple (HTML directo)
        </h2>
    </x-slot>

    <div class="py-8">
        <div class="max-w-6xl mx-auto sm:px-6 lg:px-8">
            <div class="bg-white shadow-sm sm:rounded-xl ring-1 ring-gray-200 p-6 space-y-6">

                @if ($errors->any())
                    <div class="p-3 rounded-lg bg-red-50 text-red-700 text-sm">
                        {{ $errors->first() }}
                    </div>
                @endif

                <form method="POST" action="{{ route('tests.html.run') }}" class="space-y-4">
                    @csrf
                    <div>
                        <label for="url" class="block text-sm font-medium text-gray-700">URL</label>
                        <input type="url" id="url" name="url" required
                               value="{{ old('url', $inputUrl ?? '') }}"
                               placeholder="https://www.amazon.com/s?node=4991426011"
                               class="mt-1 block w-full rounded-lg border-gray-300 focus:border-indigo-500 focus:ring-indigo-500">
                    </div>
                    <div class="flex items-center gap-3">
                        <button type="submit"
                                class="inline-flex items-center px-4 py-2 bg-indigo-600">
                            Ejecutar
                        </button>
                        @if (!empty($html))
                            <button type="button" onclick="copyHtml()"
                                    class="px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200">
                                Copiar HTML
                            </button>
                            <button type="button" onclick="downloadHtml()"
                                    class="px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200">
                                Descargar .html
                            </button>
                        @endif
                    </div>
                </form>

                @if (!empty($html))
                    <div class="border-t pt-6 space-y-6">
                        {{-- Tabs --}}
                        <div class="flex gap-2 text-sm">
                            <button class="tab-btn px-3 py-1 rounded-lg bg-gray-200" data-tab="texto">Ver HTML (texto)</button>
                            <button class="tab-btn px-3 py-1 rounded-lg" data-tab="preview">Previsualizar</button>
                        </div>

                        {{-- HTML crudo en textarea --}}
                        <div id="tab-texto" class="tab-pane">
                            <label class="block text-sm font-medium text-gray-700 mb-1">HTML</label>
                            <textarea id="htmlBox"
                                      class="w-full h-96 font-mono text-xs bg-black text-green-200 p-3 rounded-lg"
                                      readonly>@php echo $html; @endphp</textarea>
                        </div>

                        {{-- Iframe con sandbox; srcdoc seteado por JS para evitar escaping --}}
                        <div id="tab-preview" class="tab-pane hidden">
                            <label class="block text-sm font-medium text-gray-700 mb-2">Previsualización (sandbox)</label>
                            <iframe
                                style="min-height: 800px"
                                id="previewFrame"
                                class="w-full h-[600px] rounded-lg border"
                                sandbox="allow-forms allow-same-origin allow-scripts"
                                referrerpolicy="no-referrer"></iframe>
                            <p class="text-xs text-gray-500 mt-2">
                                * La previsualización usa <code>srcdoc</code> en un iframe con sandbox.
                                Algunos sitios no se verán idénticos por CSP o recursos externos bloqueados.
                            </p>
                        </div>
                    </div>
                @endif

            </div>
        </div>
    </div>

    @if (!empty($html))
        <script>
            // Cargar HTML crudo en el iframe sin escapar
            (function () {
                const rawHtml = @json($html);
                const frame = document.getElementById('previewFrame');
                if (frame) frame.srcdoc = rawHtml;
            })();

            function copyHtml() {
                const ta = document.getElementById('htmlBox');
                if (!ta) return;
                ta.select();
                ta.setSelectionRange(0, 999999);
                document.execCommand('copy');
            }

            function downloadHtml() {
                const ta = document.getElementById('htmlBox');
                if (!ta) return;
                const blob = new Blob([ta.value], { type: 'text/html;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                const ts = new Date().toISOString().replace(/[:.]/g, '-');
                a.href = url;
                a.download = `scraped-${ts}.html`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
            }

            // Tabs
            (function () {
                const btns = document.querySelectorAll('.tab-btn');
                const panes = {
                    texto: document.getElementById('tab-texto'),
                    preview: document.getElementById('tab-preview')
                };
                btns.forEach(b => b.addEventListener('click', () => {
                    btns.forEach(x => x.classList.remove('bg-gray-200'));
                    b.classList.add('bg-gray-200');
                    const tab = b.dataset.tab;
                    Object.keys(panes).forEach(k => panes[k].classList.toggle('hidden', k !== tab));
                }));
            })();
        </script>
    @endif
</x-app-layout>
