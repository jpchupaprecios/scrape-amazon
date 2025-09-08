<?php

namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Symfony\Component\Process\Process;
use Symfony\Component\HttpFoundation\StreamedResponse;

class RefinementScraperController extends Controller
{
    public function form()
    {
        return view('scraper.refinements_form');
    }

    public function stream(Request $request)
    {
        $data = $request->validate([
            'from_id' => ['required','integer','min:0'],
            'limit'   => ['required','integer','min:1','max:200'],
        ]);

        $scriptPath = base_path('node_scripts/scraper_refinements.cjs');
        $cmd = [
            'node',
            $scriptPath,
            '--fromId=' . $data['from_id'],
            '--limit='  . $data['limit'],
        ];

        // 🔧 Desactivar buffers PHP
        @ini_set('output_buffering', 'off');
        @ini_set('zlib.output_compression', 0);
        if (function_exists('apache_setenv')) {
            @apache_setenv('no-gzip', '1');
        }

        $response = new \Symfony\Component\HttpFoundation\StreamedResponse(function () use ($cmd) {
            // 🔧 Cabeceras SSE + anti-buffer
            header('Content-Type: text/event-stream');
            header('Cache-Control: no-cache, no-transform');
            header('X-Accel-Buffering: no'); // Nginx
            header('Connection: keep-alive');

            // Cerrar posibles buffers previos
            while (ob_get_level() > 0) { @ob_end_flush(); }
            @ob_implicit_flush(1);

            // Padding inicial (2KB) para romper buffers intermedios (CDN/Proxy)
            echo ':' . str_repeat(' ', 2048) . "\n\n";
            echo "event: ping\ndata: start\n\n";
            @flush();

            $env = [
                'DB_HOST'     => env('DB_HOST'),
                'DB_DATABASE' => env('DB_DATABASE'),
                'DB_USERNAME' => env('DB_USERNAME'),
                'DB_PASSWORD' => env('DB_PASSWORD'),
            ];

            $process = new \Symfony\Component\Process\Process($cmd, base_path(), $env, null, null);
            // ⚠️ PTY ayuda a “desbufferizar” la salida en algunos entornos
            if (method_exists($process, 'setPty')) {
                try { $process->setPty(true); } catch (\Throwable $e) { /* ignora si no soporta */ }
            }
            $process->start();

            // Iterador NO bloqueante (stream real)
            foreach ($process->getIterator(\Symfony\Component\Process\Process::ITER_NON_BLOCKING) as $type => $buffer) {
                if ($buffer === '') {
                    // Latido para mantener viva la conexión y forzar flush
                    echo "event: ping\ndata: tick\n\n";
                    @flush();
                    usleep(150 * 1000);
                    continue;
                }

                // Partir por líneas y emitir como "data:"
                foreach (preg_split("/(\r?\n)/", $buffer) as $line) {
                    if ($line === '') continue;

                    // Detectar líneas de estado
                    if (strpos($line, 'STATUS') === 0) {
                        echo "event: status\n";
                        echo 'data: ' . trim($line) . "\n\n";
                    } else {
                        echo 'data: ' . str_replace(["\r", "\n"], ['\r', '\n'], $line) . "\n\n";
                    }
                }
                @flush();
            }

            // Fin
            echo "event: done\ndata: ok\n\n";
            @flush();
        });

        $response->headers->set('Content-Type', 'text/event-stream');
        $response->headers->set('Cache-Control', 'no-cache, no-transform');
        $response->headers->set('X-Accel-Buffering', 'no');

        return $response;
    }
}
