<?php

namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Symfony\Component\Process\Process;

class CategoryScrapperController extends Controller
{
    public function categoriesForm()
    {
        return view('scraper.categories'); // la Blade de abajo
    }

    public function categoriesStream(Request $request)
    {
        $data = $request->validate([
            'from_id'    => ['required','integer','min:0'],
            'limit'      => ['required','integer','min:1','max:10000'],
            'max_pages'  => ['nullable','integer','min:1','max:20'],
            'concurrent' => ['nullable','integer','min:1','max:200'],
        ]);

        $script = base_path('node_scripts/scraper_categories.cjs');

        $cmd = [
            'node',
            $script,
            '--fromId='   . $data['from_id'],
            '--limit='    . $data['limit'],
        ];

        if (!empty($data['max_pages']))  $cmd[] = '--maxPages='.$data['max_pages'];
        if (!empty($data['concurrent'])) $cmd[] = '--concurrency='.$data['concurrent'];

        // anti-buffer
        @ini_set('output_buffering', 'off');
        @ini_set('zlib.output_compression', 0);
        if (function_exists('apache_setenv')) @apache_setenv('no-gzip', '1');

        return response()->stream(function () use ($cmd) {
            header('Content-Type: text/event-stream');
            header('Cache-Control: no-cache, no-transform');
            header('X-Accel-Buffering: no');
            header('Connection: keep-alive');

            while (ob_get_level() > 0) { @ob_end_flush(); }
            @ob_implicit_flush(1);

            // padding inicial
            echo ':' . str_repeat(' ', 2048) . "\n\n";
            echo "event: ping\ndata: start\n\n";
            @flush();

            $env = [
                'DB_HOST'     => env('DB_HOST'),
                'DB_DATABASE' => env('DB_DATABASE'),
                'DB_USERNAME' => env('DB_USERNAME'),
                'DB_PASSWORD' => env('DB_PASSWORD'),
            ];

            $p = new Process($cmd, base_path(), $env, null, null);
            if (method_exists($p, 'setPty')) { try { $p->setPty(true); } catch (\Throwable $e) {} }
            $p->start();

            $total = 0; $success = 0; $error = 0;

            foreach ($p as $type => $buffer) {
                if ($buffer === '') {
                    echo "event: ping\ndata: tick\n\n"; @flush(); usleep(150000); continue;
                }

                foreach (preg_split("/(\r?\n)/", $buffer) as $line) {
                    if ($line === '') continue;

                    // Parseo de marcadores del script
                    if (preg_match('/^__TOTAL_CATS__\s+(\d+)/', $line, $m)) {
                        $total = (int)$m[1];
                    } elseif (preg_match('/^__SUCCESS_CAT__/', $line)) {
                        $success++;
                    } elseif (preg_match('/^__ERROR_CAT__/', $line)) {
                        $error++;
                    }

                    $processed = $success + $error;
                    $percent = $total > 0 ? round(($processed / $total) * 100, 2) : 0;

                    echo "data: " . json_encode([
                            'log'      => $line,
                            'total'    => $total,
                            'success'  => $success,
                            'error'    => $error,
                            'percent'  => $percent,
                            'processed'=> $processed,
                        ]) . "\n\n";
                }
                @flush();
            }

            echo "event: done\ndata: ok\n\n";
            @flush();
        });
    }
}
