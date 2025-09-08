<?php

namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Symfony\Component\Process\Process;

class SimpleTestScraperController extends Controller
{
    public function form()
    {
        // Muestra el formulario vacío
        return view('tests.html_form');
    }

    public function run(Request $request)
    {
        $data = $request->validate([
            'url' => ['required', 'url'],
        ]);

        $scriptPath = base_path('node_scripts/tests/test_categories.cjs'); // ajustá la ruta si cambia

        // Pasamos las credenciales de DB que usa common.cjs
        $env = [
            'DB_HOST'     => env('DB_HOST'),
            'DB_DATABASE' => env('DB_DATABASE'),
            'DB_USERNAME' => env('DB_USERNAME'),
            'DB_PASSWORD' => env('DB_PASSWORD'),
        ];

        $cmd = ['node', $scriptPath, '--url', $data['url']]; // sin '='

        $process = new Process($cmd, base_path(), $env, null, 120); // timeout 120s
        // Si tu entorno soporta PTY y querés salida más “en vivo”:
        if (method_exists($process, 'setPty')) {
            try { $process->setPty(true); } catch (\Throwable $e) {}
        }

        try {
            $process->run(); // bloqueante (simple)
        } catch (\Throwable $e) {
            return back()->withErrors('Error al ejecutar el scraper: ' . $e->getMessage())
                ->withInput();
        }

        if (!$process->isSuccessful()) {
            // Mostramos stderr si falla
            $stderr = $process->getErrorOutput();
            return back()->withErrors($stderr ?: 'El proceso devolvió un error desconocido.')
                ->withInput();
        }

        // SimpleTestScraperController@run
        $html = $process->getOutput();

        // 1) remover códigos ANSI (colores)
        $html = preg_replace('/\x1b\[[0-9;]*m/', '', $html);

        // 2) cortar cualquier ruido anterior a <!DOCTYPE o <html>
        $pos = strpos($html, '<!DOCTYPE');
        if ($pos === false) $pos = strpos($html, '<html');
        if ($pos !== false) $html = substr($html, $pos);

        // Renderizamos la misma vista, con el HTML capturado
        return view('tests.html_form', [
            'inputUrl' => $data['url'],
            'html'     => $html,
        ]);
    }
}
