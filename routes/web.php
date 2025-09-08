<?php

use App\Http\Controllers\ProfileController;
use Illuminate\Support\Facades\Route;
use App\Http\Controllers\CategoryScrapperController;
use App\Http\Controllers\LogScrapperController;
use App\Http\Controllers\RefinementScraperController;
use App\Http\Controllers\SimpleTestScraperController;

Route::get('/', function () {
    return view('welcome');
});


Route::get('/log-scrapper-category', [LogScrapperController::class, 'index'])->name('category.scraper');

//Route::get('/', [CategoryScrapperController::class, 'index'])->name('category.scraper');

Route::get('/dashboard', function () {
    return view('dashboard');
})->middleware(['auth', 'verified'])->name('dashboard');

Route::middleware('auth')->group(function () {
    Route::get('/profile', [ProfileController::class, 'edit'])->name('profile.edit');
    Route::patch('/profile', [ProfileController::class, 'update'])->name('profile.update');
    Route::delete('/profile', [ProfileController::class, 'destroy'])->name('profile.destroy');

    Route::get('/scraper/refinements', [RefinementScraperController::class, 'form'])->name('scraper.form');
    Route::get('/scraper/refinements/stream', [RefinementScraperController::class, 'stream'])->name('scraper.stream');


    Route::get('/scraper/categories', [CategoryScrapperController::class, 'categoriesForm'])
        ->name('scraper.categories.form');

    Route::get('/scraper/categories/stream', [CategoryScrapperController::class, 'categoriesStream'])
        ->name('scraper.categories.stream');

    Route::get('/test/categories', [SimpleTestScraperController::class, 'form'])
        ->name('tests.html.form');

    Route::post('/test/categories', [SimpleTestScraperController::class, 'run'])
        ->name('tests.html.run');
});

require __DIR__.'/auth.php';
