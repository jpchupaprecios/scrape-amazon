<?php

namespace App\Http\Controllers;

use App\Models\Category;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\DB;
class LogScrapperController extends Controller
{
    public function index(Request $request)
    {
        // last row where name = 'scrapper_category'
        $lastRow = DB::table('schedules')->where('name', 'populate_search')->orderBy('id', 'desc')->first();

        $productsSearch = DB::table('product_search')->where('populate_search', $lastRow->value)->get();

        return response()->json([
            'message' => $lastRow
        ]);
    }
}
